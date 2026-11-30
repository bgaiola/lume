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
  NSDictionary *r=nil;for(int n=0;n<100;n++){r=row(pid);if(r)break;usleep(150000);}if(!r)return 3;sleep(1);
  CGDirectDisplayID disp=CGMainDisplayID();CGRect d=CGDisplayBounds(disp);CGRect w=CGRectZero;CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)r[(__bridge id)kCGWindowBounds],&w);
  fprintf(stderr,"window: %s coordinates %.1f %.1f %.1f %.1f display %.1f %.1f %.1f %.1f\n",[r[(__bridge id)kCGWindowName] UTF8String],w.origin.x,w.origin.y,w.size.width,w.size.height,d.origin.x,d.origin.y,d.size.width,d.size.height);
  double x=(w.origin.x-d.origin.x+w.size.width*0.50)/(d.size.width-1),y=(w.origin.y-d.origin.y+w.size.height*0.35)/(d.size.height-1),fy=(w.origin.y-d.origin.y+w.size.height*0.75)/(d.size.height-1);
  fprintf(stderr,"initial browser tap result=%d\n",lume_display_pointer(disp,x,y,0,NULL,granted,release));sleep(2);
  fprintf(stderr,"first tap title: %s\n",[row(pid)[(__bridge id)kCGWindowName] UTF8String]);
  if(![row(pid)[(__bridge id)kCGWindowName] containsString:@" clicked"]) {
    fprintf(stderr,"second browser tap result=%d\n",lume_display_pointer(disp,x,y,0,NULL,granted,release));sleep(2);
  }
  fprintf(stderr,"final tap title: %s\n",[row(pid)[(__bridge id)kCGWindowName] UTF8String]);
  fprintf(stderr,"chrome field: %d\n",lume_display_pointer(disp,x,fy,0,NULL,granted,release));sleep(1);uint16_t q='q';fprintf(stderr,"chrome key: %d\n",lume_display_key(disp,0,&q,1,NULL,granted));sleep(1);fprintf(stderr,"fixture title: %s\n",[row(pid)[(__bridge id)kCGWindowName] UTF8String]);return 0;
}}
EOF
clang -fobjc-arc -framework AppKit -framework ApplicationServices -framework Carbon product.m main.m -o probe
TEST_CHROME_PID=$chrome_pid ./probe
