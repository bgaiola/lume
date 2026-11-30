set -euo pipefail
native=$GITHUB_WORKSPACE/apps/desktop/src-tauri
chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
work=$(mktemp -d)
cd "$work"
cat > site.html <<'HTML'
<!doctype html><meta charset="utf-8"><title>LUME standalone QA page</title><style>*{box-sizing:border-box} body{margin:0} button,input{display:block;width:100%;height:50vh}</style><button onclick="document.title='LUME standalone QA page clicked'">Test button</button><input aria-label="Test field" oninput="if(this.value==='q')document.title='LUME standalone QA page typed'"><script>requestAnimationFrame(()=>requestAnimationFrame(()=> { document.title="LUME standalone QA page ready" }))</script>
HTML
"$chrome" --user-data-dir="$work/profile" --no-first-run --no-default-browser-check --disable-background-networking --disable-sync --disable-component-update --disable-search-engine-choice-screen --start-maximized "file://$work/site.html" > /dev/null 2>&1 &
chrome_pid=$!
trap 'kill "$chrome_pid" >/dev/null 2>&1 || true' EXIT
cp "$native/src/input/mac_display.m" product.m
python3 - <<'END'
from pathlib import Path
p=Path('product.m');s=p.read_text().replace('return NO;','return (fprintf(stderr,"guard line %d\\n",__LINE__), NO);').replace('return false;','return (fprintf(stderr,"block %d\\n",__LINE__), false);')
s=s.replace('    if (!bundle.length', '    if (app.processIdentifier != atoi(getenv("TEST_CHROME_PID"))) return NO;\n    if (!bundle.length')
s=s.replace('    if (!eligibleApplication(app))','''    fprintf(stderr,"current front %d receiver %d target %s\\n",front.processIdentifier,app.processIdentifier,[attribute(elementRef(hitItem),kAXRoleAttribute) UTF8String]);
    if (!eligibleApplication(app))''')
s=s.replace('        if (!safeElement(field, window))','''        fprintf(stderr,"key field %s window %s\\n", [attribute(elementRef(field),kAXRoleAttribute) UTF8String],[attribute(elementRef(window),kAXSubroleAttribute) UTF8String]);
        if (!safeElement(field, window))''')
s=s.replace('    BOOL needsActivation = ', '''    fprintf(stderr,"hit role %s subrole %s title %s focusedWindow %s selectedWindow %s\\n",[attribute(elementRef(hitItem),kAXRoleAttribute) UTF8String],[attribute(elementRef(hitItem),kAXSubroleAttribute) UTF8String],[attribute(elementRef(hitItem),kAXTitleAttribute) UTF8String],[attribute(elementRef(focusedWindow),kAXTitleAttribute) UTF8String],[attribute(elementRef(window),kAXTitleAttribute) UTF8String]);
    BOOL needsActivation = ''')
s=s.replace('        if (match) {', '''        if(fractions) fprintf(stderr,"row candidate %s layer %d name %s CG %.0f %.0f %.0f %.0f ax %.0f %.0f %.0f %.0f\\n", [row[(__bridge id)kCGWindowOwnerName] UTF8String],layer,[row[(__bridge id)kCGWindowName] UTF8String],rect.origin.x,rect.origin.y,rect.size.width,rect.size.height,bounds.origin.x,bounds.origin.y,bounds.size.width,bounds.size.height);
        if (match) {''')
s=s.replace('AXUIElementSetMessagingTimeout(elementRef(system), 0.15);\n        AXUIElementRef hit', 'AXUIElementSetMessagingTimeout(elementRef(system), 1.2);\n        AXUIElementRef hit')
s=s.replace('if (AXUIElementCopyElementAtPosition(elementRef(system), point.x, point.y, &hit) != kAXErrorSuccess)', '''NSTimeInterval start = NSProcessInfo.processInfo.systemUptime;
        AXError error = AXUIElementCopyElementAtPosition(elementRef(system), point.x, point.y, &hit);
        fprintf(stderr,"first live hit AX status %d elapsed %.3fs at %.0f %.0f\\n",error,NSProcessInfo.processInfo.systemUptime-start,point.x,point.y);
        if(error!=kAXErrorSuccess)''')
s=s.replace('    NSRunningApplication *app = front;', '''    if (fractions && eligibleApplication(front)) {
        id accessible = CFBridgingRelease(AXUIElementCreateApplication(front.processIdentifier));
        if (elementRef(accessible)) {
            AXUIElementSetMessagingTimeout(elementRef(accessible), 0.4);
            NSTimeInterval warm = NSProcessInfo.processInfo.systemUptime;
            id role = attribute(elementRef(accessible), kAXRoleAttribute);
            fprintf(stderr, "front role %s elapsed %.3fs\\n", [role UTF8String], NSProcessInfo.processInfo.systemUptime-warm);
        }
    }
    NSRunningApplication *app = front;''')
s=s.replace('AXUIElementSetMessagingTimeout(elementRef(system), 1.2);', 'AXUIElementSetMessagingTimeout(elementRef(system), 3.2);')
p.write_text(s)
END
cat > main.m <<'EOF'
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <unistd.h>
typedef bool (*GrantCheck)(void *);
extern bool lume_display_pointer(uint32_t,double,double,int,void*,GrantCheck,void (*)(void *));
extern bool lume_display_key(uint32_t,uint16_t,const uint16_t*,size_t,void*,GrantCheck);
static bool granted(void *a){return true;}
static void release(void *a){}
static NSDictionary *row(int pid){for(NSDictionary *r in CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly,kCGNullWindowID))) if([r[(__bridge id)kCGWindowOwnerPID] intValue]==pid && [r[(__bridge id)kCGWindowName] containsString:@"LUME standalone QA page"]) return r;return nil;}
int main(void){@autoreleasepool {
  int pid=atoi(getenv("TEST_CHROME_PID"));if(!AXIsProcessTrusted()||!CGPreflightScreenCaptureAccess())return 2;
  NSDictionary *r=nil;for(int n=0;n<100;n++){r=row(pid);if([r[(__bridge id)kCGWindowName] containsString:@" ready"])break;usleep(150000);}if(!r)return 3;sleep(5);
  CGDirectDisplayID disp=CGMainDisplayID();CGRect d=CGDisplayBounds(disp);CGRect w=CGRectZero;CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)r[(__bridge id)kCGWindowBounds],&w);
  fprintf(stderr,"window: %s coordinates %.1f %.1f %.1f %.1f display %.1f %.1f %.1f %.1f\n",[r[(__bridge id)kCGWindowName] UTF8String],w.origin.x,w.origin.y,w.size.width,w.size.height,d.origin.x,d.origin.y,d.size.width,d.size.height);
  double x=(w.origin.x-d.origin.x+w.size.width*0.50)/(d.size.width-1),y=(w.origin.y-d.origin.y+w.size.height*0.35)/(d.size.height-1),fy=(w.origin.y-d.origin.y+w.size.height*0.75)/(d.size.height-1);
  fprintf(stderr,"initial browser tap result=%d\n",lume_display_pointer(disp,x,y,0,NULL,granted,release));sleep(2);
  BOOL first = [row(pid)[(__bridge id)kCGWindowName] containsString:@" clicked"]; fprintf(stderr,"first tap title: %s\n",[row(pid)[(__bridge id)kCGWindowName] UTF8String]);
  if(![row(pid)[(__bridge id)kCGWindowName] containsString:@" clicked"]) {
    fprintf(stderr,"second browser tap result=%d\n",lume_display_pointer(disp,x,y,0,NULL,granted,release));sleep(2);
  }
  fprintf(stderr,"final tap title: %s\n",[row(pid)[(__bridge id)kCGWindowName] UTF8String]);
  fprintf(stderr,"chrome field: %d\n",lume_display_pointer(disp,x,fy,0,NULL,granted,release));sleep(1);uint16_t q='q';fprintf(stderr,"chrome key: %d\n",lume_display_key(disp,0,&q,1,NULL,granted));sleep(1);fprintf(stderr,"fixture title: %s\n",[row(pid)[(__bridge id)kCGWindowName] UTF8String]);return first && [row(pid)[(__bridge id)kCGWindowName] containsString:@" typed"] ? 0 : 7;
}}
EOF
clang -fobjc-arc -framework AppKit -framework ApplicationServices -framework Carbon product.m main.m -o probe
TEST_CHROME_PID=$chrome_pid ./probe | tee results
