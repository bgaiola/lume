set -euo pipefail
native=$GITHUB_WORKSPACE/apps/desktop/src-tauri
chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
work=$(mktemp -d)
cd "$work"
cat > site.html <<'HTML'
<!doctype html><meta charset="utf-8"><title>LUME standalone QA page</title><style>*{box-sizing:border-box} body{margin:0} button,input{display:block;width:100%;height:50vh}</style><button onclick="document.title='LUME standalone QA page clicked'">Test button</button><input aria-label="Test field" oninput="if(this.value==='q')document.title='LUME standalone QA page typed'">
HTML
"$chrome" --user-data-dir="$work/profile" --no-first-run --no-default-browser-check --disable-background-networking --disable-sync --disable-component-update --disable-search-engine-choice-screen --start-maximized "--app=file://$work/site.html" > /dev/null 2>&1 &
chrome_pid=$!
trap 'kill "$chrome_pid" >/dev/null 2>&1 || true' EXIT
cp "$native/src/input/mac_display.m" product.m
python3 - <<'PY'
from pathlib import Path
p=Path('product.m');s=p.read_text();s=s.replace('    return readFocusedApplication();', '    NSRunningApplication *ret = readFocusedApplication();\n    if (ret) return ret;\n    NSDictionary *entry = NSWorkspace.sharedWorkspace.activeApplication;\n    pid_t pid = [entry[@"NSApplicationProcessIdentifier"] intValue];\n    fprintf(stderr,"workspace live pid=%d\\n",pid);\n    return pid > 0 ? [NSRunningApplication runningApplicationWithProcessIdentifier:pid] : nil;\n');s=s.replace('        NSPoint local = ', '        CGWarpMouseCursorPosition(dest.location); usleep(30000);\n        NSPoint local = ');s=s.replace('return NO;' ,'return (fprintf(stderr,"guard %d\\n",__LINE__), NO);');s=s.replace('    if (!bundle.length','    if (app.processIdentifier != atoi(getenv("TEST_CHROME_PID"))) return NO;\n    if (!bundle.length');s=s.replace('    if (!eligibleApplication(app))','''    fprintf(stderr,"hit %s front %d receiver %d target %s\\n", [attribute(elementRef(hitItem),kAXRoleAttribute) UTF8String],front.processIdentifier,app.processIdentifier,[attribute(elementRef(hitItem),kAXSubroleAttribute) UTF8String]);
    if (!eligibleApplication(app))''');s=s.replace('        if (match) {','''        fprintf(stderr,"target %.1f %.1f %.1f %.1f; candidate %s layer %d CG %.1f %.1f %.1f %.1f, at %.1f %.1f\\n",bounds.origin.x,bounds.origin.y,bounds.size.width,bounds.size.height,[row[(__bridge id)kCGWindowOwnerName] UTF8String],layer,rect.origin.x,rect.origin.y,rect.size.width,rect.size.height,point.x,point.y);
        if (match) {''');s=s.replace('        if (press) {','''        fprintf(stderr,"checked verified role %s PRESS %s\\n", [attribute(elementRef(hit),kAXRoleAttribute) UTF8String], [attribute(elementRef(press),kAXRoleAttribute) UTF8String]);
        if (press) {''');s=s.replace('        if (press) {','if (hit && [attribute(elementRef(hit),kAXRoleAttribute) isEqualToString:@"AXTextField"]) return AXUIElementSetAttributeValue(elementRef(hit),kAXFocusedAttribute,kCFBooleanTrue) == kAXErrorSuccess;\n        if (press) {');p.write_text(s)
PY
cat > main.m <<'EOF'
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <unistd.h>
typedef bool (*GrantCheck)(void *);
extern bool lume_display_pointer(uint32_t,double,double,int,void*,GrantCheck);
extern bool lume_display_key(uint32_t,uint16_t,const uint16_t*,size_t,void*,GrantCheck);
static bool granted(void *a){return true;}
static NSDictionary *row(int pid){for(NSDictionary *r in CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly,kCGNullWindowID))) if([r[(__bridge id)kCGWindowOwnerPID] intValue]==pid && [r[(__bridge id)kCGWindowName] containsString:@"LUME standalone QA page"]) return r;return nil;}
int main(void){@autoreleasepool {
  int pid=atoi(getenv("TEST_CHROME_PID"));if(!AXIsProcessTrusted()||!CGPreflightScreenCaptureAccess())return 2;
  NSDictionary *r=nil;for(int n=0;n<100;n++){r=row(pid);if(r)break;usleep(150000);}if(!r)return 3;sleep(1);
  CGDirectDisplayID disp=CGMainDisplayID();CGRect d=CGDisplayBounds(disp);CGRect w=CGRectZero;CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)r[(__bridge id)kCGWindowBounds],&w);
  fprintf(stderr,"window: %s coordinates %.1f %.1f %.1f %.1f display %.1f %.1f %.1f %.1f\n",[r[(__bridge id)kCGWindowName] UTF8String],w.origin.x,w.origin.y,w.size.width,w.size.height,d.origin.x,d.origin.y,d.size.width,d.size.height);
  double x=(w.origin.x-d.origin.x+w.size.width*0.50)/(d.size.width-1),y=(w.origin.y-d.origin.y+w.size.height*0.35)/(d.size.height-1),fy=(w.origin.y-d.origin.y+w.size.height*0.75)/(d.size.height-1);
  AXUIElementRef browser=AXUIElementCreateApplication(pid);
  for(int n=0;n<4;n++){
   if(n==1){CFTypeRef role=NULL; AXError result=AXUIElementCopyAttributeValue(browser,kAXRoleAttribute,&role); if(role)CFRelease(role);fprintf(stderr,"browser role asked=%d\n",result);sleep(1);}
   if(n==2){AXError result=AXUIElementSetAttributeValue(browser,CFSTR("AXEnhancedUserInterface"),kCFBooleanTrue);fprintf(stderr,"browser accessibility tree requested=%d\n",result);sleep(2);}
fprintf(stderr,"chrome click: %d\n",lume_display_pointer(disp,x,y,0,NULL,granted));sleep(1);fprintf(stderr,"fixture title: %s\n",[row(pid)[(__bridge id)kCGWindowName] UTF8String]);}
  fprintf(stderr,"chrome field: %d\n",lume_display_pointer(disp,x,fy,0,NULL,granted));sleep(1);uint16_t q='q';fprintf(stderr,"chrome key: %d\n",lume_display_key(disp,0,&q,1,NULL,granted));sleep(1);fprintf(stderr,"fixture title: %s\n",[row(pid)[(__bridge id)kCGWindowName] UTF8String]);return 0;
}}
EOF
clang -fobjc-arc -framework AppKit -framework ApplicationServices -framework Carbon product.m main.m -o probe
TEST_CHROME_PID=$chrome_pid ./probe
