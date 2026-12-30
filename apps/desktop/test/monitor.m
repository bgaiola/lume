// Plugs a monitor that does not exist into this Mac, on the left of the main one and lower. It says where, and
// stays for as long as its input is open: `monitor <points across> <points down> <pixels in each point>`.
#import <AppKit/AppKit.h>

// The system has them and says nothing about them. Browsers try themselves with them too.
@interface CGVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned)width height:(unsigned)height refreshRate:(double)rate;
@end
@interface CGVirtualDisplaySettings : NSObject
@property(nonatomic) unsigned hiDPI;
@property(retain, nonatomic) NSArray<CGVirtualDisplayMode *> *modes;
@end
@interface CGVirtualDisplayDescriptor : NSObject
@property(retain, nonatomic) NSString *name;
@property(nonatomic) unsigned maxPixelsWide, maxPixelsHigh, vendorID, productID, serialNum;
@property(nonatomic) CGSize sizeInMillimeters;
@property(retain, nonatomic) dispatch_queue_t queue;
@end
@interface CGVirtualDisplay : NSObject
@property(readonly, nonatomic) CGDirectDisplayID displayID;
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)about;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@end

static CGVirtualDisplayMode *mode(unsigned across, unsigned down) {
  return [[NSClassFromString(@"CGVirtualDisplayMode") alloc] initWithWidth:across height:down refreshRate:60];
}

static void fail(const char *why) {
  printf("failed %s\n", why);
  exit(1);
}

int main(int count, char **words) {
  @autoreleasepool {
    if (count != 4) fail("three numbers");
    unsigned across = atoi(words[1]), down = atoi(words[2]), dense = atoi(words[3]);
    CGVirtualDisplayDescriptor *about = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
    if (!about) fail("this system does not have them");
    about.name = @"Monitor de prueba";
    about.maxPixelsWide = across * dense;
    about.maxPixelsHigh = down * dense;
    about.sizeInMillimeters = CGSizeMake(across * 0.25, down * 0.25);
    about.vendorID = 0x4C55;
    about.productID = 0x4D45;
    about.serialNum = 1;
    about.queue = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
    CGVirtualDisplay *display = [[NSClassFromString(@"CGVirtualDisplay") alloc] initWithDescriptor:about];
    if (!display) fail("plugging it");
    CGVirtualDisplaySettings *settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
    settings.hiDPI = dense > 1;
    settings.modes = @[ mode(across * dense, down * dense), mode(across, down) ];
    if (![display applySettings:settings]) fail("its sizes");

    CGDirectDisplayID number = display.displayID;
    for (int turn = 0; turn < 100 && !CGDisplayIsActive(number); turn++) usleep(100000);
    NSDictionary *all = @{(id)kCGDisplayShowDuplicateLowResolutionModes : @YES};
    NSArray *modes = CFBridgingRelease(CGDisplayCopyAllDisplayModes(number, (__bridge CFDictionaryRef)all));
    CGDisplayModeRef chosen = NULL;
    for (id one in modes) {
      CGDisplayModeRef each = (__bridge CGDisplayModeRef)one;
      if (CGDisplayModeGetWidth(each) == across && CGDisplayModeGetHeight(each) == down &&
          CGDisplayModeGetPixelWidth(each) == across * dense) {
        chosen = each;
      }
    }
    if (!chosen) fail("that size");
    CGDisplayConfigRef plan;
    CGBeginDisplayConfiguration(&plan);
    CGConfigureDisplayWithDisplayMode(plan, number, chosen, NULL);
    CGConfigureDisplayOrigin(plan, number, -(int)across, 120);
    if (CGCompleteDisplayConfiguration(plan, kCGConfigureForSession) != kCGErrorSuccess) fail("its place");
    sleep(2);

    CGRect place = CGDisplayBounds(number);
    printf("ready %d %d %d %d\n", (int)place.origin.x, (int)place.origin.y, (int)place.size.width, (int)place.size.height);
    fflush(stdout);
    while (getchar() != EOF) {
    }
  }
  return 0;
}
