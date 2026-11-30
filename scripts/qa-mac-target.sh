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
cat > main.m <<'EOF'
#import <Foundation/Foundation.h>
#import <ApplicationServices/ApplicationServices.h>
#include <unistd.h>
typedef bool (*GrantCheck)(void *);
extern bool lume_display_pointer(uint32_t, double, double, int, void *, GrantCheck, void (*)(void *));
extern bool lume_display_key(uint32_t, uint16_t, const uint16_t *, size_t, void *, GrantCheck);
static bool granted(void *unused) {return true;}
static void release(void *unused) {}
static void state(void) {
   fprintf(stderr,"selected state=%s picker=%s qtybutton=%d qtyfield=%d\n", [[NSString stringWithContentsOfFile:@"selected.state" encoding:NSUTF8StringEncoding error:nil] UTF8String], [[NSString stringWithContentsOfFile:@"picker.state" encoding:NSUTF8StringEncoding error:nil] UTF8String], access("selected.click", F_OK)==0,access("selected.key", F_OK)==0);
}
int main(int argc,char **argv) {
  @autoreleasepool {
    if (!AXIsProcessTrusted() || !CGPreflightScreenCaptureAccess()) return 3;
    uint32_t display=atoi(argv[1]); double x=atof(argv[2]),y=atof(argv[3]);
    state(); fprintf(stderr,"first focus=%d\n", lume_display_pointer(display,x,y,0,NULL,granted,release)); sleep(1); state();
    if (![[NSString stringWithContentsOfFile:@"selected.state" encoding:NSUTF8StringEncoding error:nil] isEqualToString:@"active"]) {
      fprintf(stderr,"retry focus=%d\n",lume_display_pointer(display,x,y,0,NULL,granted,release)); sleep(1); state();
    }
    fprintf(stderr,"window action=%d\n", lume_display_pointer(display,x,y,0,NULL,granted,release)); sleep(1); state();
    fprintf(stderr,"button confirmed=%d\n",access("selected.click",F_OK)==0);
    fprintf(stderr,"field click=%d\n", lume_display_pointer(display,atof(argv[4]),atof(argv[5]),0,NULL,granted,release)); sleep(1); state();
    uint16_t q='q'; fprintf(stderr,"field key=%d\n",lume_display_key(display,0,&q,1,NULL,granted)); sleep(1); state();
    fprintf(stderr,"field confirmed=%d\n",access("selected.key",F_OK)==0);
    fprintf(stderr,"drawing click=%d\n",lume_display_pointer(display,atof(argv[6]),atof(argv[7]),0,NULL,granted,release)); sleep(1);
    fprintf(stderr,"drawing confirmed=%d\n",access("selected.drawing",F_OK)==0);
    if(access("selected.click",F_OK) || access("selected.key",F_OK) || access("selected.drawing",F_OK) || !access("selected.wrong-field",F_OK)) return 4;
  }
  return 0;
}
EOF
clang -fobjc-arc -framework AppKit -framework ApplicationServices -framework Carbon product.m main.m -o probe
./probe "$(awk '{print $2}' selected.ids)" $(cat selected.points)
