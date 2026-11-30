set -eu
native=apps/desktop/src-tauri
work=$(mktemp -d)
cd "$work"
swiftc "$GITHUB_WORKSPACE/$native/tests/fixtures/macos-share.swift" -o fixture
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
sleep 1
cp "$GITHUB_WORKSPACE/$native/src/input/mac_display.m" product.m
python3 - <<'END'
from pathlib import Path
p=Path("product.m")
s=p.read_text()
s=s.replace("return NO;",'return (fprintf(stderr,"blocked at %d\\n",__LINE__), NO);')
s=s.replace("        if (match) {", """        fprintf(stderr, "expected PID=%d rect %.0f %.0f %.0f %.0f; candidate owner=%s same=%d layer=%d alpha=%g rectangle %.0f %.0f %.0f %.0f; point %.0f %.0f\\n",pid,bounds.origin.x,bounds.origin.y,bounds.size.width,bounds.size.height,[row[(__bridge id)kCGWindowOwnerName] UTF8String],[row[(__bridge id)kCGWindowOwnerPID] intValue] == pid,[row[(__bridge id)kCGWindowLayer] intValue],[row[(__bridge id)kCGWindowAlpha] doubleValue],rect.origin.x,rect.origin.y,rect.size.width,rect.size.height,point.x,point.y);
        if (match) {""")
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
int main(int argc,char **argv) {
  @autoreleasepool {
    if (!AXIsProcessTrusted() || !CGPreflightScreenCaptureAccess()) return 3;
    uint32_t display=atoi(argv[1]); double x=atof(argv[2]),y=atof(argv[3]);
    fprintf(stderr,"first focus=%d\n", lume_display_pointer(display,x,y,0,NULL,granted)); sleep(1);
    fprintf(stderr,"window action=%d\n", lume_display_pointer(display,x,y,0,NULL,granted)); sleep(1);
    fprintf(stderr,"button confirmed=%d\n",access("selected.click",F_OK)==0);
    fprintf(stderr,"field click=%d\n", lume_display_pointer(display,atof(argv[4]),atof(argv[5]),0,NULL,granted)); sleep(1);
    uint16_t q='q'; fprintf(stderr,"field key=%d\n",lume_display_key(display,0,&q,1,NULL,granted)); sleep(1);
    fprintf(stderr,"field confirmed=%d\n",access("selected.key",F_OK)==0);
  }
  return 0;
}
EOF
clang -fobjc-arc -framework AppKit -framework ApplicationServices -framework Carbon product.m main.m -o probe
./probe "$(awk '{print $2}' selected.ids)" $(cat selected.points)
