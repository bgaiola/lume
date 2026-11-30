// Button and keyboard events are posted only to the selected eligible application.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <pwd.h>
#import <sys/sysctl.h>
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

static BOOL isSystemCursor(NSDictionary *row, pid_t owner, int layer) {
    if (layer != CGWindowLevelForKey(kCGCursorWindowLevelKey) ||
        ![row[(__bridge id)kCGWindowOwnerName] isEqualToString:@"Window Server"]) return NO;
    // On Tahoe the pointer itself can be a WindowServer window above the clicked
    // pixel. Never treat another process' window at this level as a cursor.
    int query[] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, owner };
    struct kinfo_proc info = {0};
    size_t size = sizeof(info);
    if (sysctl(query, 4, &info, &size, NULL, 0) != 0 || size != sizeof(info) ||
        strcmp(info.kp_proc.p_comm, "WindowServer") != 0) return NO;
    struct passwd account;
    struct passwd *found = NULL;
    char buffer[2048];
    return getpwnam_r("_windowserver", &account, buffer, sizeof(buffer), &found) == 0 &&
           found && info.kp_eproc.e_ucred.cr_uid == found->pw_uid;
}

static CGWindowID windowOnScreen(CGRect screen, const CGPoint *point, pid_t pid, const CGRect *bounds) {
    // WindowServer includes otherwise inaccessible overlays. A pointer must hit the topmost
    // surface at this point; a keyboard event must name the focused window on this display.
    NSArray *rows = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    for (NSDictionary *row in rows) {
        if ([row[(__bridge id)kCGWindowAlpha] doubleValue] <= 0) continue;
        CGRect rect;
        NSDictionary *rawBounds = row[(__bridge id)kCGWindowBounds];
        if (!rawBounds || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)rawBounds, &rect)) return kCGNullWindowID;
        if (point && !CGRectContainsPoint(rect, *point)) continue;
        pid_t owner = [row[(__bridge id)kCGWindowOwnerPID] intValue];
        int layer = [row[(__bridge id)kCGWindowLayer] intValue];
        if (point && isSystemCursor(row, owner, layer)) continue;
        if (point && layer == CGWindowLevelForKey(kCGDockWindowLevelKey) && CGRectEqualToRect(rect, screen)) {
            // macOS Tahoe's Dock publishes a full-display surface even over normal apps.
            // The pointer is independently checked by AX. Only this
            // Apple-owned full-display surface is transparent to this secondary z-order check.
            NSRunningApplication *overlay = [NSRunningApplication runningApplicationWithProcessIdentifier:owner];
            if ([overlay.bundleIdentifier isEqualToString:@"com.apple.dock"] &&
                [overlay.bundleURL.path isEqualToString:@"/System/Library/CoreServices/Dock.app"]) continue;
        }
        if (layer == 0 && (!pid || owner == pid) && (!bounds || CGRectEqualToRect(rect, *bounds)))
            return [row[(__bridge id)kCGWindowNumber] unsignedIntValue];
        if (point) return kCGNullWindowID;
    }
    return kCGNullWindowID;
}

static id accessibleApplication(pid_t pid) {
    id app = CFBridgingRelease(AXUIElementCreateApplication(pid));
    if (elementRef(app)) {
        AXUIElementSetMessagingTimeout(elementRef(app), 0.4);
        // Chromium creates its native accessibility tree when a client first requests
        // the application role. Do this before asking which control is under the finger.
        attribute(elementRef(app), kAXRoleAttribute);
        AXUIElementSetMessagingTimeout(elementRef(app), 0.15);
    }
    return app;
}

static BOOL destination(CGDirectDisplayID display, const CGPoint *fractions, BOOL firstClick,
                        struct Destination *out, id __autoreleasing *hit) {
    if (!AXIsProcessTrusted() || !CGPreflightScreenCaptureAccess() || !CGDisplayIsActive(display) ||
        CGDisplayIsAsleep(display) || IsSecureEventInputEnabled()) return NO;
    CGRect screen = CGDisplayBounds(display);
    if (CGRectIsEmpty(screen)) return NO;
    NSRunningApplication *front = focusedApplication();
    NSRunningApplication *app = front;
    id frontAX = nil;
    CGWindowID originalWindow = kCGNullWindowID;
    id hitItem = nil;
    CGPoint point = CGPointZero;
    if (fractions) {
        point = CGPointMake(screen.origin.x + round(fractions->x * (screen.size.width - 1)),
                            screen.origin.y + round(fractions->y * (screen.size.height - 1)));
        if (firstClick) {
            // Pin the visible window before a cold application's accessibility tree loads.
            originalWindow = windowOnScreen(screen, &point, 0, NULL);
            if (!originalWindow) return NO;
            if (eligibleApplication(front)) frontAX = accessibleApplication(front.processIdentifier);
        }
        id system = CFBridgingRelease(AXUIElementCreateSystemWide());
        if (!elementRef(system)) return NO;
        // A newly opened app can take longer to answer its first hit test. Pointer
        // motion and the final pre-dispatch recheck keep their short deadline.
        AXUIElementSetMessagingTimeout(elementRef(system), firstClick ? 3.2 : 0.15);
        AXUIElementRef hit = NULL;
        if (AXUIElementCopyElementAtPosition(elementRef(system), point.x, point.y, &hit) != kAXErrorSuccess) return NO;
        hitItem = CFBridgingRelease(hit);
        pid_t hitPid = 0;
        if (!elementRef(hitItem) || AXUIElementGetPid(elementRef(hitItem), &hitPid) != kAXErrorSuccess) return NO;
        app = [NSRunningApplication runningApplicationWithProcessIdentifier:hitPid];
    }
    if (!eligibleApplication(app)) return NO;
    pid_t pid = app.processIdentifier;
    id axApp = frontAX && pid == front.processIdentifier ? frontAX : accessibleApplication(pid);
    if (!elementRef(axApp)) return NO;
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

    CGWindowID target = windowOnScreen(screen, fractions ? &point : NULL, pid, &bounds);
    if (firstClick && target != originalWindow) return NO;
    if (!target || focusedApplication().processIdentifier != front.processIdentifier ||
        !CGRectEqualToRect(screen, CGDisplayBounds(display))) return NO;
    if (needsActivation && (!front || (front.processIdentifier != getpid() && !eligibleApplication(front)))) return NO;
    if (hit) *hit = hitItem;
    *out = (struct Destination){ pid, target, point, bounds, needsActivation };
    return YES;
}

typedef bool (*GrantCheck)(void *);
static BOOL canDispatch(CGDirectDisplayID display, void *context, GrantCheck granted) {
    return CGDisplayIsActive(display) && !CGDisplayIsAsleep(display) && AXIsProcessTrusted() && CGPreflightScreenCaptureAccess() &&
           !IsSecureEventInputEnabled() && granted(context);
}

typedef void (*ReleaseGrant)(void *);

struct TaggedMove {
    int64_t tag;
    CGEventRef received;
};

static CGEventRef receiveMove(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *raw) {
    struct TaggedMove *move = raw;
    if (type == kCGEventMouseMoved && !move->received &&
        CGEventGetIntegerValueField(event, kCGEventSourceUserData) == move->tag) {
        move->received = CGEventCreateCopy(event);
        CFRunLoopStop(CFRunLoopGetCurrent());
    }
    return event;
}

static BOOL pointerIsFree(void) {
    return !CGEventSourceButtonState(kCGEventSourceStateCombinedSessionState, kCGMouseButtonLeft) &&
           !CGEventSourceButtonState(kCGEventSourceStateCombinedSessionState, kCGMouseButtonRight) &&
           !CGEventSourceButtonState(kCGEventSourceStateCombinedSessionState, kCGMouseButtonCenter);
}

// WindowServer attaches the window-relative coordinates to a real pointer movement.
// Directly constructing a foreign-window NSEvent leaves AppKit's local position at (-1,-1).
// Observe only our tagged move for this PID. No key or button goes to the session event queue.
static CGEventRef copyWindowMove(CGDirectDisplayID display, struct Destination dest,
                                void *context, GrantCheck granted, ReleaseGrant release) {
    struct TaggedMove move = {0};
    arc4random_buf(&move.tag, sizeof(move.tag));
    if (!move.tag) return NULL;
    CFMachPortRef port = CGEventTapCreateForPid(dest.pid, kCGTailAppendEventTap, kCGEventTapOptionListenOnly,
        CGEventMaskBit(kCGEventMouseMoved), receiveMove, &move);
    if (!port) return NULL;
    CFRunLoopSourceRef source = CFMachPortCreateRunLoopSource(NULL, port, 0);
    CGEventRef motion = CGEventCreateMouseEvent(NULL, kCGEventMouseMoved, dest.location, kCGMouseButtonLeft);
    CFRunLoopRef loop = CFRunLoopGetCurrent();
    CFStringRef mode = CFSTR("LumeManualPointer");
    if (source && motion) {
        CFRunLoopAddSource(loop, source, mode);
        CGEventSetIntegerValueField(motion, kCGEventSourceUserData, move.tag);
        if (pointerIsFree() && canDispatch(display, context, granted)) {
            BOOL positioned = CGWarpMouseCursorPosition(dest.location) == kCGErrorSuccess;
            if (positioned) CGEventPost(kCGSessionEventTap, motion);
            release(context);
            if (positioned) CFRunLoopRunInMode(mode, 0.18, false);
        }
        CFRunLoopRemoveSource(loop, source, mode);
    }
    CFMachPortInvalidate(port);
    CFRelease(port);
    if (source) CFRelease(source);
    if (motion) CFRelease(motion);
    return move.received;
}

static BOOL coordinateClick(CGDirectDisplayID display, CGPoint fractions, struct Destination dest,
                            int button, void *context, GrantCheck granted, ReleaseGrant release) {
    if (button < 0 || button > 2) return NO;
    CGEventRef motion = copyWindowMove(display, dest, context, granted, release);
    if (!motion) return NO;
    if ([NSEvent eventWithCGEvent:motion].windowNumber != dest.window) {
        // After crossing a window, Quartz can already name the new hovered window
        // while AppKit still directs this event to the old one. Refresh only the
        // pointer move, without pressing anything or changing the approved target.
        CFRelease(motion);
        [NSThread sleepForTimeInterval:0.035];
        motion = copyWindowMove(display, dest, context, granted, release);
        if (!motion) return NO;
    }
    struct Destination current;
    BOOL matches = [NSEvent eventWithCGEvent:motion].windowNumber == dest.window &&
        CGPointEqualToPoint(CGEventGetLocation(motion), dest.location) &&
        CGEventGetIntegerValueField(motion, kCGEventTargetUnixProcessID) == dest.pid &&
        CGEventGetIntegerValueField(motion, kCGMouseEventWindowUnderMousePointer) == dest.window &&
        CGEventGetIntegerValueField(motion, kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent) == dest.window &&
        destination(display, &fractions, NO, &current, NULL) && !current.needsActivation &&
        current.pid == dest.pid && current.window == dest.window &&
        CGRectEqualToRect(current.bounds, dest.bounds) && CGPointEqualToPoint(current.location, dest.location);
    CGEventRef down = matches ? CGEventCreateCopy(motion) : NULL;
    CGEventRef up = matches ? CGEventCreateCopy(motion) : NULL;
    CFRelease(motion);
    BOOL sent = NO;
    if (down && up) {
        const CGEventType downs[] = { kCGEventLeftMouseDown, kCGEventRightMouseDown, kCGEventOtherMouseDown };
        const CGEventType ups[] = { kCGEventLeftMouseUp, kCGEventRightMouseUp, kCGEventOtherMouseUp };
        CGEventSetType(down, downs[button]);
        CGEventSetType(up, ups[button]);
        CGEventRef events[] = { down, up };
        for (size_t i = 0; i < 2; i++) {
            CGEventSetFlags(events[i], 0);
            CGEventSetIntegerValueField(events[i], kCGMouseEventClickState, 1);
            CGEventSetIntegerValueField(events[i], kCGMouseEventButtonNumber, button);
        }
        if ([NSEvent eventWithCGEvent:down].windowNumber == dest.window &&
            [NSEvent eventWithCGEvent:up].windowNumber == dest.window &&
            pointerIsFree() && canDispatch(display, context, granted)) {
            CGEventPostToPid(dest.pid, down);
            CGEventPostToPid(dest.pid, up);
            sent = YES;
        }
    }
    if (down) CFRelease(down);
    if (up) CFRelease(up);
    return sent;
}

bool lume_display_pointer(uint32_t display, double x, double y, int button,
                          void *context, GrantCheck granted, ReleaseGrant release) {
    @autoreleasepool {
        struct Destination dest;
        CGPoint fraction = CGPointMake(x, y);
        id hit = nil;
        if (!destination(display, &fraction, button >= 0, &dest, &hit)) return false;
        if (button == -1) {
            return pointerIsFree() && canDispatch(display, context, granted) &&
                CGWarpMouseCursorPosition(dest.location) == kCGErrorSuccess;
        }
        if (dest.needsActivation) {
            // The first click activates a visible normal application. It cannot press a control.
            // A subsequent click will resolve its target afresh after WindowServer changes focus.
            id app = CFBridgingRelease(AXUIElementCreateApplication(dest.pid));
            if (!app || !canDispatch(display, context, granted)) return false;
            AXUIElementSetMessagingTimeout(elementRef(app), 0.15);
            return AXUIElementSetAttributeValue(elementRef(app), kAXFrontmostAttribute, kCFBooleanTrue) == kAXErrorSuccess;
        }
        id press = button == 0 ? pressedControl(hit) : nil;
        NSString *role = button == 0 ? attribute(elementRef(hit), kAXRoleAttribute) : nil;
        if (press || [role isEqualToString:@"AXTextField"] || [role isEqualToString:@"AXTextArea"]) {
            AXUIElementRef item = elementRef(press ?: hit);
            AXUIElementSetMessagingTimeout(item, 0.15);
            if (!canDispatch(display, context, granted)) return false;
            return press ? AXUIElementPerformAction(item, kAXPressAction) == kAXErrorSuccess :
                AXUIElementSetAttributeValue(item, kAXFocusedAttribute, kCFBooleanTrue) == kAXErrorSuccess;
        }
        return coordinateClick(display, fraction, dest, button, context, granted, release);
    }
}

bool lume_display_key(uint32_t display, uint16_t code, const uint16_t *text, size_t length, void *context, GrantCheck granted) {
    @autoreleasepool {
        struct Destination dest;
        if (!destination(display, NULL, NO, &dest, NULL) || !canDispatch(display, context, granted)) return false;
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
