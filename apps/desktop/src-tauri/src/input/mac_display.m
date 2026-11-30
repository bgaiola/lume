// Inputs are posted to an eligible application PID, never to the global event queue.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <unistd.h>

// Called only after the person presses Permitir in the bundled Lume window.
void lume_request_accessibility(void) {
    @autoreleasepool {
        NSDictionary *options = @{ (__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES };
        AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
    }
}

static id attribute(AXUIElementRef element, CFStringRef name) {
    CFTypeRef value = NULL;
    if (!element || AXUIElementCopyAttributeValue(element, name, &value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}

static AXUIElementRef elementRef(id item) {
    return item && CFGetTypeID((__bridge CFTypeRef)item) == AXUIElementGetTypeID()
        ? (__bridge AXUIElementRef)item : NULL;
}

static BOOL sameElement(id left, id right) {
    return elementRef(left) && elementRef(right) && CFEqual((__bridge CFTypeRef)left, (__bridge CFTypeRef)right);
}

static BOOL axBounds(AXUIElementRef window, CGRect *result) {
    id pos = attribute(window, kAXPositionAttribute);
    id size = attribute(window, kAXSizeAttribute);
    if (!pos || !size || CFGetTypeID((__bridge CFTypeRef)pos) != AXValueGetTypeID() ||
        CFGetTypeID((__bridge CFTypeRef)size) != AXValueGetTypeID()) return NO;
    return AXValueGetValue((__bridge AXValueRef)pos, kAXValueCGPointType, &result->origin) &&
           AXValueGetValue((__bridge AXValueRef)size, kAXValueCGSizeType, &result->size) &&
           !CGRectIsEmpty(*result);
}

static NSRunningApplication *readFocusedApplication(void) {
    // Read the live accessibility focus. NSWorkspace.frontmostApplication can keep
    // reporting the previous process on an input worker without an AppKit run loop.
    id system = CFBridgingRelease(AXUIElementCreateSystemWide());
    if (system) AXUIElementSetMessagingTimeout(elementRef(system), 0.15);
    id focused = attribute(elementRef(system), kAXFocusedApplicationAttribute);
    pid_t pid = 0;
    if (!elementRef(focused) || AXUIElementGetPid(elementRef(focused), &pid) != kAXErrorSuccess) {
        // A newly opened Chromium window can have no accessibility focus yet. Use
        // the live Launch Services identity rather than a worker's cached front app.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        NSDictionary *active = NSWorkspace.sharedWorkspace.activeApplication;
#pragma clang diagnostic pop
        pid = [active[@"NSApplicationProcessIdentifier"] intValue];
    }
    return pid > 0 ? [NSRunningApplication runningApplicationWithProcessIdentifier:pid] : nil;
}

static NSRunningApplication *focusedApplication(void) {
    NSRunningApplication *front = readFocusedApplication();
    if (front) return front;
    // The first system-wide AX query can precede WindowServer's focus notification.
    // Retry once, on the input worker; a missing focus still blocks this event.
    [NSThread sleepForTimeInterval:0.045];
    return readFocusedApplication();
}

static BOOL eligibleApplication(NSRunningApplication *app) {
    if (!app || app.processIdentifier == getpid() || app.activationPolicy != NSApplicationActivationPolicyRegular) return NO;
    NSString *bundle = app.bundleIdentifier.lowercaseString;
    if (!bundle.length || [bundle isEqualToString:@"app.lume.desktop"]) return NO;
    // Some privileged Apple windows (notably System Settings) are ordinary AXStandardWindows.
    for (NSString *prefix in @[@"com.apple.systempreferences", @"com.apple.systemsettings",
                                @"com.apple.securityagent", @"com.apple.securityui", @"com.apple.authorization",
                                @"com.apple.loginwindow", @"com.apple.localauthentication", @"com.apple.installer",
                                @"com.apple.keychainaccess", @"com.apple.passwords", @"com.apple.security.keychainaccess"])
        if ([bundle hasPrefix:prefix]) return NO;
    return YES;
}

static id ownerWindow(id item) {
    if ([attribute(elementRef(item), kAXRoleAttribute) isEqual:@"AXWindow"]) return item;
    return attribute(elementRef(item), kAXWindowAttribute);
}

static BOOL safeElement(id item, id window) {
    // A sheet or secure field may be inside a standard window. Walk only to the same window.
    for (int level = 0; level < 64 && elementRef(item); ++level) {
        if (sameElement(item, window)) return YES;
        NSString *role = attribute(elementRef(item), kAXRoleAttribute);
        NSString *subrole = attribute(elementRef(item), kAXSubroleAttribute);
        if (!role || [role isEqualToString:@"AXSheet"] || [role isEqualToString:@"AXDialog"] ||
            [subrole isEqualToString:@"AXSecureTextField"] || [subrole isEqualToString:@"AXSystemDialog"] ||
            [subrole isEqualToString:@"AXDialog"]) return NO;
        // A browser may expose more than 64 DOM ancestors; an unresolved target stays blocked.
        item = attribute(elementRef(item), kAXParentAttribute);
    }
    return NO;
}

struct Destination {
    pid_t pid;
    CGWindowID window;
    CGPoint location;
    CGRect bounds;
    BOOL needsActivation;
};

static id pressedControl(id item) {
    for (int level = 0; level < 6 && elementRef(item); ++level) {
        NSString *role = attribute(elementRef(item), kAXRoleAttribute);
        if ([role isEqualToString:@"AXWindow"]) break;
        if ([@[@"AXButton", @"AXCheckBox", @"AXRadioButton", @"AXLink", @"AXPopUpButton"] containsObject:role]) return item;
        if (![role isEqualToString:@"AXStaticText"] && ![role isEqualToString:@"AXImage"]) break;
        item = attribute(elementRef(item), kAXParentAttribute);
    }
    return nil;
}

static BOOL destination(CGDirectDisplayID display, const CGPoint *fractions, struct Destination *out, id __autoreleasing *hit) {
    if (!AXIsProcessTrusted() || !CGPreflightScreenCaptureAccess() || !CGDisplayIsActive(display) ||
        CGDisplayIsAsleep(display) || IsSecureEventInputEnabled()) return NO;
    CGRect screen = CGDisplayBounds(display);
    if (CGRectIsEmpty(screen)) return NO;
    NSRunningApplication *front = focusedApplication();
    NSRunningApplication *app = front;
    id hitItem = nil;
    CGPoint point = CGPointZero;
    if (fractions) {
        point = CGPointMake(screen.origin.x + round(fractions->x * (screen.size.width - 1)),
                            screen.origin.y + round(fractions->y * (screen.size.height - 1)));
        id system = CFBridgingRelease(AXUIElementCreateSystemWide());
        if (!elementRef(system)) return NO;
        AXUIElementSetMessagingTimeout(elementRef(system), 0.15);
        AXUIElementRef hit = NULL;
        if (AXUIElementCopyElementAtPosition(elementRef(system), point.x, point.y, &hit) != kAXErrorSuccess) return NO;
        hitItem = CFBridgingRelease(hit);
        pid_t hitPid = 0;
        if (!elementRef(hitItem) || AXUIElementGetPid(elementRef(hitItem), &hitPid) != kAXErrorSuccess) return NO;
        app = [NSRunningApplication runningApplicationWithProcessIdentifier:hitPid];
    }
    if (!eligibleApplication(app)) return NO;
    pid_t pid = app.processIdentifier;
    id axApp = CFBridgingRelease(AXUIElementCreateApplication(pid));
    if (!elementRef(axApp)) return NO;
    AXUIElementSetMessagingTimeout(elementRef(axApp), 0.15);
    id focusedWindow = attribute(elementRef(axApp), kAXFocusedWindowAttribute);
    id window = fractions ? ownerWindow(hitItem) : focusedWindow;
    BOOL needsActivation = pid != front.processIdentifier;
    // Activating a process selects its own key window; never bring forward a different
    // window (which might be on another display) in place of the one actually touched.
    if (!sameElement(window, focusedWindow)) return NO;
    if (!elementRef(window) ||
        ![attribute(elementRef(window), kAXSubroleAttribute) isEqual:@"AXStandardWindow"] ||
        [attribute(elementRef(window), kAXModalAttribute) boolValue] ||
        [attribute(elementRef(window), CFSTR("AXSheets")) count] > 0) return NO;
    CGRect bounds = CGRectZero;
    if (!axBounds(elementRef(window), &bounds) || !CGRectIntersectsRect(screen, bounds)) return NO;

    if (fractions) {
        if (!CGRectContainsPoint(bounds, point) || !safeElement(hitItem, window)) return NO;
    } else {
        id field = attribute(elementRef(axApp), kAXFocusedUIElementAttribute);
        if (!safeElement(field, window)) return NO;
        // A maximised window can extend below the display. For a window crossing its edge,
        // bind the keyboard to the focused control only when its bounds are on this display.
        if (!CGRectContainsRect(screen, bounds)) {
            CGRect fieldBounds = CGRectZero;
            if (!axBounds(elementRef(field), &fieldBounds) || !CGRectContainsRect(screen, fieldBounds)) return NO;
        }
    }

    // WindowServer includes otherwise inaccessible overlays. A pointer must hit the topmost
    // surface at this point; a keyboard event must name the focused window on this display.
    NSArray *rows = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    CGWindowID target = 0;
    for (NSDictionary *row in rows) {
        if ([row[(__bridge id)kCGWindowAlpha] doubleValue] <= 0) continue;
        CGRect rect;
        NSDictionary *rawBounds = row[(__bridge id)kCGWindowBounds];
        if (!rawBounds || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)rawBounds, &rect)) return NO;
        if (fractions && !CGRectContainsPoint(rect, point)) continue;
        pid_t owner = [row[(__bridge id)kCGWindowOwnerPID] intValue];
        int layer = [row[(__bridge id)kCGWindowLayer] intValue];
        if (fractions && layer == CGWindowLevelForKey(kCGDockWindowLevelKey) && CGRectEqualToRect(rect, screen)) {
            // macOS Tahoe's Dock publishes a full-display surface even over normal apps.
            // AX already hit the actual ordinary application at this point. Only this
            // Apple-owned full-display surface is transparent to this secondary z-order check.
            NSRunningApplication *overlay = [NSRunningApplication runningApplicationWithProcessIdentifier:owner];
            if ([overlay.bundleIdentifier isEqualToString:@"com.apple.dock"] &&
                [overlay.bundleURL.path isEqualToString:@"/System/Library/CoreServices/Dock.app"]) continue;
        }
        BOOL match = owner == pid && layer == 0 &&
                     CGRectEqualToRect(rect, bounds);
        if (match) { target = [row[(__bridge id)kCGWindowNumber] unsignedIntValue]; break; }
        if (fractions) return NO;
    }
    if (!target || focusedApplication().processIdentifier != front.processIdentifier ||
        !CGRectEqualToRect(screen, CGDisplayBounds(display))) return NO;
    if (needsActivation && (!front || (front.processIdentifier != getpid() && !eligibleApplication(front)))) return NO;
    if (hit) *hit = hitItem;
    *out = (struct Destination){ pid, target, point, bounds, needsActivation };
    return YES;
}

typedef bool (*GrantCheck)(void *);
static BOOL canDispatch(CGDirectDisplayID display, void *context, GrantCheck granted) {
    return CGDisplayIsActive(display) && AXIsProcessTrusted() && CGPreflightScreenCaptureAccess() &&
           !IsSecureEventInputEnabled() && granted(context);
}

bool lume_display_pointer(uint32_t display, double x, double y, int button, void *context, GrantCheck granted) {
    @autoreleasepool {
        struct Destination dest;
        CGPoint fraction = CGPointMake(x, y);
        id hit = nil;
        if (!destination(display, &fraction, &dest, &hit)) return false;
        id press = button == 0 && !dest.needsActivation ? pressedControl(hit) : nil;
        NSString *role = button == 0 && !dest.needsActivation ? attribute(elementRef(hit), kAXRoleAttribute) : nil;
        BOOL focusText = [role isEqualToString:@"AXTextField"] || [role isEqualToString:@"AXTextArea"];
        if (!canDispatch(display, context, granted)) return false;
        // Warping alone never clicks, drags or releases a physical user's mouse button.
        if (button == -1) return CGWarpMouseCursorPosition(dest.location) == kCGErrorSuccess;
        if (dest.needsActivation) {
            // The first click activates a visible normal application. It cannot press a control.
            // A subsequent click will resolve its target afresh after WindowServer changes focus.
            id app = CFBridgingRelease(AXUIElementCreateApplication(dest.pid));
            return app && AXUIElementSetAttributeValue(elementRef(app), kAXFrontmostAttribute, kCFBooleanTrue) == kAXErrorSuccess;
        }
        if (focusText) {
            // Focus the exact editable element that the finger hit before sending keys.
            AXUIElementSetMessagingTimeout(elementRef(hit), 0.15);
            return AXUIElementSetAttributeValue(elementRef(hit), kAXFocusedAttribute, kCFBooleanTrue) == kAXErrorSuccess;
        }
        if (press) {
            // AppKit buttons track the physical pointer while held. The native action
            // is a single click on the exact accessibility object under the user's finger.
            AXUIElementSetMessagingTimeout(elementRef(press), 0.15);
            return AXUIElementPerformAction(elementRef(press), kAXPressAction) == kAXErrorSuccess;
        }
        const NSEventType downs[] = { NSEventTypeLeftMouseDown, NSEventTypeRightMouseDown, NSEventTypeOtherMouseDown };
        const NSEventType ups[] = { NSEventTypeLeftMouseUp, NSEventTypeRightMouseUp, NSEventTypeOtherMouseUp };
        if (button < 0 || button > 2) return false;
        // A Quartz mouse event created without an AppKit window number can be ignored by
        // the receiving NSApplication. Bind both coordinate systems to the approved window.
        NSPoint local = NSMakePoint(dest.location.x - CGRectGetMinX(dest.bounds),
                                    CGRectGetMaxY(dest.bounds) - dest.location.y);
        for (int i = 0; i < 2; i++) {
            NSEvent *event = [NSEvent mouseEventWithType:i == 0 ? downs[button] : ups[button]
                location:local modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                windowNumber:dest.window context:nil eventNumber:0 clickCount:1 pressure:i == 0 ? 1 : 0];
            CGEventRef cg = event.CGEvent;
            if (!cg) return false;
            CGEventSetLocation(cg, dest.location);
            CGEventSetFlags(cg, 0);
            CGEventSetIntegerValueField(cg, kCGMouseEventButtonNumber, button);
            CGEventSetIntegerValueField(cg, kCGMouseEventWindowUnderMousePointer, dest.window);
            CGEventSetIntegerValueField(cg, kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent, dest.window);
            CGEventPostToPid(dest.pid, cg);
        }
        return true;
    }
}

bool lume_display_key(uint32_t display, uint16_t code, const uint16_t *text, size_t length, void *context, GrantCheck granted) {
    @autoreleasepool {
        struct Destination dest;
        if (!destination(display, NULL, &dest, NULL) || !canDispatch(display, context, granted)) return false;
        NSString *characters;
        if (length) {
            characters = [NSString stringWithCharacters:text length:length];
        } else {
            unichar special;
            switch (code) {
                case 51: special = NSBackspaceCharacter; break;
                case 36: special = NSCarriageReturnCharacter; break;
                case 117: special = NSDeleteFunctionKey; break;
                case 123: special = NSLeftArrowFunctionKey; break;
                case 124: special = NSRightArrowFunctionKey; break;
                case 125: special = NSDownArrowFunctionKey; break;
                case 126: special = NSUpArrowFunctionKey; break;
                case 115: special = NSHomeFunctionKey; break;
                case 119: special = NSEndFunctionKey; break;
                default: return false;
            }
            characters = [NSString stringWithCharacters:&special length:1];
        }
        for (int i = 0; i < 2; i++) {
            NSEvent *event = [NSEvent keyEventWithType:i == 0 ? NSEventTypeKeyDown : NSEventTypeKeyUp
                location:NSZeroPoint modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
                windowNumber:dest.window context:nil characters:characters
                charactersIgnoringModifiers:characters isARepeat:NO keyCode:code];
            CGEventRef cg = event.CGEvent;
            if (!cg) return false;
            CGEventSetFlags(cg, 0);
            if (length) CGEventKeyboardSetUnicodeString(cg, length, text);
            CGEventPostToPid(dest.pid, cg);
        }
        return true;
    }
}
