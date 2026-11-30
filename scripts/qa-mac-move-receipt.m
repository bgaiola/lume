struct ProbeMove { int64_t tag; CGEventRef result; };
static CGEventRef findTaggedMove(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *raw) {
    struct ProbeMove *move=raw;
    if(type==kCGEventMouseMoved && CGEventGetIntegerValueField(event,kCGEventSourceUserData)==move->tag) {
        if (!move->result) move->result=CGEventCreateCopy(event);
        CFRunLoopStop(CFRunLoopGetCurrent());
    }
    return event;
}
static BOOL trialAnnotation(struct Destination dest,int button,BOOL forPid) {
    struct ProbeMove move={(int64_t)arc4random()+1,NULL};
    CGEventMask mask=CGEventMaskBit(kCGEventMouseMoved);
    CFMachPortRef port = forPid?CGEventTapCreateForPid(dest.pid,kCGTailAppendEventTap,kCGEventTapOptionListenOnly,mask,findTaggedMove,&move):
        CGEventTapCreate(kCGAnnotatedSessionEventTap,kCGTailAppendEventTap,kCGEventTapOptionListenOnly,mask,findTaggedMove,&move);
    if(!port){fprintf(stderr,"annotated tap unavailable\\n");return NO;}
    CFRunLoopSourceRef loop=CFMachPortCreateRunLoopSource(NULL,port,0);
    CFRunLoopAddSource(CFRunLoopGetCurrent(),loop,kCFRunLoopDefaultMode);
    CGEventRef motion=CGEventCreateMouseEvent(NULL,kCGEventMouseMoved,dest.location,kCGMouseButtonLeft);
    CGEventSetIntegerValueField(motion,kCGEventSourceUserData,move.tag);
    CGEventPost(kCGSessionEventTap,motion);
    CFRunLoopRunInMode(kCFRunLoopDefaultMode,0.3,false);
    CFMachPortInvalidate(port);
    CFRunLoopRemoveSource(CFRunLoopGetCurrent(),loop,kCFRunLoopDefaultMode);
    CFRelease(loop); CFRelease(port); CFRelease(motion);
    if(!move.result){fprintf(stderr,"annotated movement not received\\n");return NO;}
    CGEventRef copied=move.result;
    CGPoint p=CGEventGetLocation(copied);
    long long pid=CGEventGetIntegerValueField(copied,kCGEventTargetUnixProcessID), under=CGEventGetIntegerValueField(copied,kCGMouseEventWindowUnderMousePointer), handles=CGEventGetIntegerValueField(copied,kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent);
    NSEvent *converted=[NSEvent eventWithCGEvent:copied];
    fprintf(stderr,"annotated metadata pid %lld expected %d under %lld handles %lld window %ld expected %u location %.0f %.0f ns %.0f %.0f\\n",pid,dest.pid,under,handles,(long)converted.windowNumber,dest.window,p.x,p.y,converted.locationInWindow.x,converted.locationInWindow.y);
    if(!CGPointEqualToPoint(p,dest.location)||pid!=dest.pid || (handles!=dest.window && under != dest.window && converted.windowNumber!=dest.window)) {CFRelease(copied);return NO;}
    for(int i=0;i<2;i++){
       CGEventRef event=CGEventCreateCopy(copied);
       CGEventSetType(event,i==0?kCGEventLeftMouseDown:kCGEventLeftMouseUp);
       CGEventSetIntegerValueField(event,kCGMouseEventButtonNumber,0);
       CGEventSetIntegerValueField(event,kCGMouseEventClickState,1);
       CGEventSetFlags(event,0);
       CGEventPostToPid(dest.pid,event);CFRelease(event);
    }
    CFRelease(copied);
    return YES;
}
