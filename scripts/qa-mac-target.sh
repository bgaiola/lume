set -eu
native=apps/desktop/src-tauri
work=$(mktemp -d)
cd "$work"
cp "$GITHUB_WORKSPACE/$native/tests/fixtures/macos-share.swift" fixture.swift
python3 - <<'END'
from pathlib import Path
p=Path('fixture.swift');s=p.read_text();s=s.replace('app.run()',r'''
let listener = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown,.leftMouseUp]) { e in
    print("receiver", token, "kind",e.type.rawValue, "target",e.windowNumber,"own",window.windowNumber, "local",e.locationInWindow, "screen",NSEvent.mouseLocation,"cg",e.cgEvent?.location as Any)
    fflush(stdout)
    return e
}
app.run()''');p.write_text(s)
END
swiftc fixture.swift -o fixture
for name in selected picker; do
  mkdir -p "$name.app/Contents/MacOS"
  cp fixture "$name.app/Contents/MacOS/fixture"
  cat > "$name.app/Contents/Info.plist" <<EOF
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>fixture</string><key>CFBundleIdentifier</key><string>es.lume.test.$name</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleName</key><string>$name</string></dict></plist>
EOF
  "./$name.app/Contents/MacOS/fixture" "$name" "$work" &
  for i in {1..120}; do test ! -f "$name.ids" || break; sleep .1; done
done
trap 'jobs -p | xargs -n1 kill || true' EXIT
touch picker.small
for i in {1..100}; do test ! -f picker.small && test "$(cat picker.state)" = active && test "$(cat selected.state)" = background && break; sleep .1; done
sleep 1
cp "$GITHUB_WORKSPACE/$native/src/input/mac_display.m" product.m
python3 - <<'END'
from pathlib import Path
p=Path("product.m")
s=p.read_text()
s=s.replace("return NO;",'return (fprintf(stderr,"blocked at %d\\n",__LINE__), NO);')
s=s.replace('    if (!bundle.length', '    if (![bundle hasPrefix:@"es.lume.test."]) return NO;\n    if (!bundle.length')
s=s.replace('    *out = (struct Destination)', '    fprintf(stderr,"resolved pid %d front %d needsActivation %d\\n", pid, front.processIdentifier, needsActivation);\n    *out = (struct Destination)')
s=s.replace('            CGEventPostToPid(dest.pid, cg);', '            fprintf(stderr,"pressed cg type=%d loc %.0f %.0f win field %lld nswin %ld\\n",(int)CGEventGetType(cg),CGEventGetLocation(cg).x,CGEventGetLocation(cg).y,(long long)CGEventGetIntegerValueField(cg,kCGMouseEventWindowUnderMousePointer),(long)event.windowNumber);\n            CGEventPostToPid(dest.pid, cg);')
s=s.replace('        NSPoint local = ', '        if (getenv("QA_WARP")) { CGWarpMouseCursorPosition(dest.location); usleep(30000); }\n        NSPoint local = ')
s=s.replace("        if (match) {", """        fprintf(stderr, "expected PID=%d rect %.0f %.0f %.0f %.0f; candidate owner=%s same=%d layer=%d alpha=%g rectangle %.0f %.0f %.0f %.0f; point %.0f %.0f\\n",pid,bounds.origin.x,bounds.origin.y,bounds.size.width,bounds.size.height,[row[(__bridge id)kCGWindowOwnerName] UTF8String],[row[(__bridge id)kCGWindowOwnerPID] intValue] == pid,[row[(__bridge id)kCGWindowLayer] intValue],[row[(__bridge id)kCGWindowAlpha] doubleValue],rect.origin.x,rect.origin.y,rect.size.width,rect.size.height,point.x,point.y);
        if (match) {""")
s=s.replace('            CGEventRef cg = event.CGEvent;', '''            CGEventRef cg = event.CGEvent;
            if (getenv("QA_WARP") && getenv("QA_MODE") && i >= 0) {
                const char *mode = getenv("QA_MODE");
                if (!strcmp(mode, "carbon")) {
                    EventRef ce = (EventRef)event.eventRef;
                    if (ce) {
                        HIPoint relative = {dest.location.x - dest.bounds.origin.x, dest.location.y - dest.bounds.origin.y};
                        OSStatus param = SetEventParameter(ce,kEventParamWindowMouseLocation,typeHIPoint,sizeof(relative),&relative);
                        NSEvent *rebuilt = [NSEvent eventWithEventRef:ce];
                        fprintf(stderr,"Carbon param %d ref %d new %d\\n",param,!!ce,!!rebuilt);
                        if(rebuilt.CGEvent) cg=rebuilt.CGEvent;
                    }
                } else if(!strcmp(mode,"raw")) {
                    cg = (CGEventRef)CFAutorelease(CGEventCreateMouseEvent(NULL, (CGEventType)(i==0 ? downs[button] : ups[button]), dest.location, (CGMouseButton)button));
                }
            }''',1)
s=s.replace('            CGEventSetLocation(cg, dest.location);','''            const char *variant = getenv("QA_MODE") ?: "default";
            fprintf(stderr,"sender %s NS %.1f %.1f quartz %.1f %.1f\\n",variant,event.locationInWindow.x,event.locationInWindow.y,CGEventGetLocation(cg).x,CGEventGetLocation(cg).y);
            if(strcmp(variant,"native-unmodified") && strcmp(variant,"carbon")) CGEventSetLocation(cg,dest.location);''')
s=s.replace('CGEventPostToPid(dest.pid, cg);','''if(getenv("QA_MODE") && !strcmp(getenv("QA_MODE"),"psn")){
                ProcessSerialNumber psn={0,0};if(GetProcessForPID(dest.pid,&psn)==noErr)CGEventPostToPSN(&psn,cg);
            } else CGEventPostToPid(dest.pid,cg);''',1)
import os
s=s.replace('typedef bool (*GrantCheck)',(Path(os.environ['GITHUB_WORKSPACE'])/'scripts/qa-mac-move-receipt.m').read_text()+'\ntypedef bool (*GrantCheck)')
s=s.replace('        const NSEventType downs[]', '''        const char *annotation=getenv("QA_MODE");
        if(annotation && (!strcmp(annotation,"monitor-own-pid") || !strcmp(annotation,"monitor-source-tag")))
            return trialAnnotation(dest,button,!strcmp(annotation,"monitor-own-pid"));
        const NSEventType downs[]''')
p.write_text(s)
END
cat > main.m <<'EOF'
#import <Foundation/Foundation.h>
#import <ApplicationServices/ApplicationServices.h>
#include <unistd.h>
typedef bool (*GrantCheck)(void *);
extern bool lume_display_pointer(uint32_t, double, double, int, void *, GrantCheck);
extern bool lume_display_key(uint32_t, uint16_t, const uint16_t *, size_t, void *, GrantCheck);
static bool granted(void *unused) {return true;}
static void state(void) {
   fprintf(stderr,"selected state=%s picker=%s qtybutton=%d qtyfield=%d\n", [[NSString stringWithContentsOfFile:@"selected.state" encoding:NSUTF8StringEncoding error:nil] UTF8String], [[NSString stringWithContentsOfFile:@"picker.state" encoding:NSUTF8StringEncoding error:nil] UTF8String], access("selected.click", F_OK)==0,access("selected.key", F_OK)==0);
}
int main(int argc,char **argv) {
  @autoreleasepool {
    if (!AXIsProcessTrusted() || !CGPreflightScreenCaptureAccess()) return 3;
    uint32_t display=atoi(argv[1]); double x=atof(argv[2]),y=atof(argv[3]);
    state(); fprintf(stderr,"first focus=%d\n", lume_display_pointer(display,x,y,0,NULL,granted)); sleep(1); state();
    if (![[NSString stringWithContentsOfFile:@"selected.state" encoding:NSUTF8StringEncoding error:nil] isEqualToString:@"active"]) {
      fprintf(stderr,"retry focus=%d\n",lume_display_pointer(display,x,y,0,NULL,granted)); sleep(1); state();
    }
    fprintf(stderr,"window action=%d\n", lume_display_pointer(display,x,y,0,NULL,granted)); sleep(1); state();
    fprintf(stderr,"button confirmed=%d\n",access("selected.click",F_OK)==0);
    fprintf(stderr,"field click=%d\n", lume_display_pointer(display,atof(argv[4]),atof(argv[5]),0,NULL,granted)); sleep(1); state();
    uint16_t q='q'; fprintf(stderr,"field key=%d\n",lume_display_key(display,0,&q,1,NULL,granted)); sleep(1); state();
    fprintf(stderr,"field confirmed=%d\n",access("selected.key",F_OK)==0);
    fprintf(stderr,"drawing click=%d\n",lume_display_pointer(display,atof(argv[6]),atof(argv[7]),0,NULL,granted)); sleep(1);
    fprintf(stderr,"drawing confirmed=%d\n",access("selected.drawing",F_OK)==0);
    setenv("QA_WARP","1",1);
    fprintf(stderr,"drawing targeted warp=%d\n",lume_display_pointer(display,atof(argv[6]),atof(argv[7]),0,NULL,granted)); sleep(1);
    fprintf(stderr,"drawing after warp=%d\n",access("selected.drawing",F_OK)==0);
    char *modes[] = {"monitor-own-pid","monitor-source-tag"};
    for (int j=0;j<2;j++) {
        char *mode = modes[j];
        setenv("QA_MODE",mode,1); unlink("selected.drawing");
        fprintf(stderr,"%s posted=%d\n",mode,lume_display_pointer(display,atof(argv[6]),atof(argv[7]),0,NULL,granted)); sleep(1);
        fprintf(stderr,"%s drawn=%d\n",mode,access("selected.drawing",F_OK)==0);
    }
  }
  return 0;
}
EOF
clang -fobjc-arc -framework AppKit -framework ApplicationServices -framework Carbon product.m main.m -o probe
./probe "$(awk '{print $2}' selected.ids)" $(cat selected.points)
