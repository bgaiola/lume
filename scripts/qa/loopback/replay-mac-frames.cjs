/* Replay only images captured from an ephemeral QA monitor. Never run on a user's desktop. */
const assert = require('node:assert/strict');
const {createRequire} = require('node:module');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const {createServer} = require('node:http');
const {setTimeout:delay} = require('node:timers/promises');
const {webkit,chromium} = createRequire(path.resolve('package.json'))('playwright-core');
const run = process.env.LUME_MONITOR_WORK || '/tmp/lume-monitor-qa';
const dir=process.env.LUME_QA_CUSTOMER_DIST || path.resolve('apps/client-web/dist');
const wait=async name=>{for(let i=0;i<1500;i++){try{return await fs.readFile(path.join(run,name),'utf8');}catch{}try{await fs.access(path.join(run,'failed'));throw Error('Viewer failed');}catch(e){if(e.code!=='ENOENT')throw e;}await delay(100);}throw Error('No '+name+' marker');};
const server=createServer(async(req,res)=>{try{const u=new URL(req.url,'http://127.0.0.1:5174').pathname;const name=path.extname(u)?u.slice(1):'index.html';if(name.includes('..'))throw Error();const b=await fs.readFile(path.join(dir,name));res.setHeader('Content-Type',({'.css':'text/css','.js':'application/javascript','.html':'text/html','.svg':'image/svg+xml'})[path.extname(name)]||'application/octet-stream');res.end(b);}catch{res.writeHead(404);res.end();}});
let browser;
(async()=>{
 assert.equal(process.argv.length,4,'Usage: node replay-mac-frames.cjs qa-red.jpg qa-blue.jpg');
 const images=await Promise.all(process.argv.slice(2).map(async f=>{const b=await fs.readFile(f);assert.equal(b.readUInt16BE(),0xffd8);assert.ok(b.length<8e6);console.log('QA JPEG SHA256',crypto.createHash('sha256').update(b).digest('hex'));return b.toString('base64');}));
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(5174,'127.0.0.1',resolve);});
 const engine=process.env.LUME_QA_SENDER_ENGINE||'webkit';assert.ok(['webkit','chromium'].includes(engine));
 browser=engine==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.LUME_TEST_CHROME});
 const ctx=await browser.newContext();
 const isLocal=u=>['localhost','127.0.0.1','[::1]'].includes(new URL(u).hostname);
 await ctx.route('**/*',r=>isLocal(r.request().url())?r.continue():r.abort());
 await ctx.routeWebSocket('**/*',r=>isLocal(r.url())?r.connectToServer():r.close());
 await ctx.addInitScript((images)=>{
  const frames=images.map(v=>Uint8Array.from(atob(v),c=>c.charCodeAt(0)));
  let session=null;window.__qaColour=0;
  window.lumeDesktop={async invoke(command,args){
   if(command==='share_displays')return [{id:27,title:'Monitor macOS QA'}];
   if(command==='share_windows')return [];
   if(command==='begin_display_share'){if(args.displayId!==27||!args.session||session)throw Error('Wrong source/session');session=args.session;return;}
   if(command==='share_frame'){if(!session || args.session!==session)throw Error('Session ended');return frames[window.__qaColour].buffer;}
   if(command==='end_share'){session=null;return;}
   throw Error('Unexpected native call '+command);
  }};
 },images);
 const code=(await wait('ready')).trim();const p=await ctx.newPage();
 await p.goto('http://127.0.0.1:5174');await p.getByLabel('Código de sesión').fill(code);
 await p.getByRole('button',{name:'Entrar',exact:true}).click();
 await p.locator('#share-window').selectOption('display:27');await p.getByRole('button',{name:'Compartir pantalla'}).click();
 console.log('QA replay transmitting from',engine);await wait('red-seen');await p.evaluate(()=>window.__qaColour=1);
 await wait('blue-seen');await delay(15000);await p.evaluate(()=>window.__qaColour=0);await wait('pass');
 console.log('PASS red/blue/red replay, original JPEG bytes, real sender canvas and receiver RTC');
})().catch(e=>{console.error('Replay failed',e.message.split('\n')[0]);process.exitCode=1;}).finally(async()=>{await browser?.close();server.close();});
