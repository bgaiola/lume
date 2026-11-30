/* Disposable CI only. Run from the built Lume checkout, with a locally configured QA .app. */
const {createRequire}=require('node:module');
const {createServer}=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const root=process.cwd();
const fromRoot=createRequire(path.join(root,'package.json'));
const fromSignal=createRequire(path.join(root,'services/signaling/package.json'));
const {webkit,devices}=fromRoot('playwright-core');
const {Server}=fromSignal('socket.io');
const {sign}=fromSignal('jsonwebtoken');
const {authenticatePeer}=fromSignal('./dist/auth.js');
const {registerSocketHandlers}=fromSignal('./dist/handlers.js');
const {RoomRegistry}=fromSignal('./dist/rooms.js');
const log=fromSignal('pino')({enabled:false});
const rooms=new RoomRegistry(log);
const secret=crypto.randomBytes(48).toString('hex');
const run=process.env.LUME_MONITOR_WORK || '/tmp/lume-monitor-qa';
const code='Q7T2K';
const id='c123456789012345678901234';
const claims={sub:id,sessionId:id,sessionCode:code};
const issued=type=>sign({...claims,type,organizationId:null},secret,{expiresIn:'8m'});
const host=issued('session-host'),guest=issued('session-join');
const api='http://localhost:3000',signal='http://127.0.0.1:3001',panel='http://127.0.0.1:5173';
const devOrigins=new Set([panel,'http://localhost:5173','http://localhost:5174','http://127.0.0.1:5174','http://localhost:5175','http://127.0.0.1:5175','tauri://localhost','http://tauri.localhost','https://tauri.localhost','lume://app']);
const iceServers=process.env.LUME_QA_TURN ? [{urls:['turn:'+process.env.LUME_QA_TURN],username:'lumeqa',credential:'lume-qa-loopback-only'}] : [];
const expiresAt=new Date(Date.now()+480000).toISOString();
const info={id,code,hostId:id,hostName:'QA',expiresAt};
const joinUrl='http://localhost:5174/'+code;
let joined=false;
const apiServer=createServer((req,res)=>{const origin=req.headers.origin;
 if(origin&&!devOrigins.has(origin)){res.writeHead(403);res.end();return;}
 if(origin)res.setHeader('Access-Control-Allow-Origin',origin);
 res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Credentials','true');res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');
 if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
 const u=new URL(req.url,api).pathname;
 let data;
 if(u==='/v1/sessions/'+code+'/info' && req.method==='GET') data=info;
 else if(u==='/v1/sessions/'+code+'/host-token' && req.headers.authorization==='Bearer qa-viewer' && req.method==='POST')data={hostToken:host,hostTokenExpiresAt:expiresAt,iceServers,signalingUrl:signal,joinUrl};
 else if(u==='/v1/sessions/'+code+'/join' && req.method==='POST'){data={joinToken:guest,session:info,iceServers,signalingUrl:signal};joined=true;}
 else if(u==='/health')data={ok:true};
 else {res.writeHead(404);return res.end();}
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));
});
const signalServer=createServer();const io=new Server(signalServer,{cors:{origin:[...devOrigins],credentials:true},transports:['websocket','polling']});
io.use((socket,next)=>{try{socket.data.peer=authenticatePeer(socket.handshake.auth,secret);next();}catch{next(new Error('invalid local credential'));}});
io.on('connection',socket=>{
 const role=socket.data.peer.role;
 console.log('signal',role,'connected');
 socket.onAny((event,payload)=>{
  if(event==='webrtc:ice')console.log('signal',role,'candidate');
  const type=payload?.description?.type;
  if(event==='webrtc:sdp'&&['offer','answer','rollback','pranswer'].includes(type))console.log('signal',role,type);
 });
 socket.on('disconnect',()=>console.log('signal',role,'disconnected'));
 registerSocketHandlers(io,socket,rooms,log,{async reportEnded(){}});
});
const dir=process.env.LUME_QA_PANEL_DIST || path.join(root,'apps/web/dist');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
// This probe observes the ordinary video, buttons and decoded pixels in the actual Safari tab.
function observe({id,expiresAt}){
 localStorage.setItem('lume-auth',JSON.stringify({version:0,state:{user:{id,email:'qa@example.invalid'},accessToken:'qa-viewer',accessTokenExpiresAt:expiresAt}}));
 const report=async data=>{const r=await fetch('/qa-observations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});if(!r.ok)throw Error('Local observer '+r.status);};
 (async()=>{
  const ua=navigator.userAgent;await report({event:'boot',userAgent:ua});
  let phase='red-seen';
  function sample(){
   const v=document.querySelector('video');
   const uiPhrases=['En vivo','Esperando al cliente','Esperando la primera imagen','Conectando','Negociando','Imagen en pausa','Recuperando la imagen','Conexión perdida','Sesión finalizada'];
   const ui=uiPhrases.filter(s=>document.body?.textContent?.includes(s));
   const d={event:'diagnostic',phase,ui,tabVisible:document.visibilityState==='visible',video:!!v};
   if(!v)return d;
   const rect=v.getBoundingClientRect();
   const track=v.srcObject?.getVideoTracks?.()[0];
   Object.assign(d,{width:v.videoWidth,height:v.videoHeight,ready:v.readyState,paused:v.paused,muted:v.muted,playsInline:v.playsInline,opacity:getComputedStyle(v).opacity,inView:rect.width>0&&rect.height>0&&rect.bottom>0&&rect.top<innerHeight,frames:v.getVideoPlaybackQuality?.().totalVideoFrames??v.webkitDecodedFrameCount??null,errorCode:v.error?.code??null,trackMuted:track?.muted??null,trackState:track?.readyState??null});
   if(v.readyState>=2&&v.videoWidth>0){
    try{const c=document.createElement('canvas');c.width=48;c.height=32;const ctx=c.getContext('2d');ctx.drawImage(v,0,0,48,32);const pixels=ctx.getImageData(0,0,48,32).data;
     let red=0,blue=0,black=0,rMax=0,gMax=0,bMax=0;
     for(let i=0;i<pixels.length;i+=4){const [r,g,b]=pixels.subarray(i,i+3);rMax=Math.max(r,rMax);gMax=Math.max(g,gMax);bMax=Math.max(b,bMax);if(r>125&&r>1.75*g&&r>1.65*b)red++;if(b>130&&b>1.7*r&&b>1.35*g)blue++;if(Math.max(r,g,b)<12)black++;}
     Object.assign(d,{redCells:red,blueCells:blue,blackCells:black,rMax,gMax,bMax});
    }catch{d.pixelReadFailed=true;}
   }
   return d;
  }
  const pulse=()=>report(sample()).catch(()=>{});const interval=setInterval(pulse,4000);document.addEventListener('visibilitychange',pulse);await pulse();
  let previous;
  for(const [colour,event] of [['red','red-seen'],['blue','blue-seen'],['red','red-returned']]){
   phase=event;await pulse();
   for(;;){
    await new Promise(resolve=>setTimeout(resolve,185));
    const video=document.querySelector('video');
    if(!video||video.paused||video.readyState<2||video.videoWidth<300||getComputedStyle(video).opacity!=='1'||document.visibilityState!=='visible')continue;
    const box=video.getBoundingClientRect();if(box.width<100||box.height<70||box.bottom<0||box.top>innerHeight)continue;
    const c=document.createElement('canvas');c.width=48;c.height=32;const ctx=c.getContext('2d');ctx.drawImage(video,0,0,48,32);
    const pixels=ctx.getImageData(0,0,48,32).data;const hits=[];
    for(let i=0;i<pixels.length;i+=4){const [r,g,b]=pixels.subarray(i,i+3);if(colour==='red'?r>125&&r>1.75*g&&r>1.65*b:b>130&&b>1.7*r&&b>1.35*g)hits.push(i/4);}
    if(hits.length<65)continue;if(previous&&hits.filter(cell=>previous.includes(cell)).length<50)continue;
    previous=hits;
    await report({event,width:video.videoWidth,height:video.videoHeight,colourCells:hits.length,frames:video.getVideoPlaybackQuality?.().totalVideoFrames??video.webkitDecodedFrameCount??null,viewWidth:innerWidth});break;
   }
  }
  clearInterval(interval);document.removeEventListener('visibilitychange',pulse);const button=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Solicitar control'));
  const capture=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Capturar pantalla'));
  if(!button?.disabled||!capture||capture.disabled)throw Error('Monitor buttons unexpected');await report({event:'pass'});
 })().catch(e=>report({event:'failed',reason:e.message}).catch(()=>{}));
}
const probe='('+observe.toString()+')('+JSON.stringify({id,expiresAt})+')';
const mark=async(name,value='ok')=>fs.writeFile(path.join(run,name),value+'\n',{mode:0o600});
const events=['boot','red-seen','blue-seen','red-returned','pass'];
let state=0,failed=null;
async function observeRequest(req,res){
 if(req.headers.origin!==panel){res.writeHead(403);return res.end();}
 let input='';for await(const chunk of req){input+=chunk;if(input.length>2000){res.writeHead(413);return res.end();}}
 const d=JSON.parse(input);
 if(d.event==='diagnostic'){const allowed='phase ui tabVisible video width height ready paused muted playsInline opacity inView frames errorCode trackMuted trackState redCells blueCells blackCells rMax gMax bMax pixelReadFailed'.split(' ');console.log('Safari diagnostic',JSON.stringify(Object.fromEntries(allowed.filter(k=>Object.hasOwn(d,k)).map(k=>[k,d[k]]))).slice(0,1000));res.end('ok');return;}
 if(d.event==='failed'){failed='Observer: '+String(d.reason).slice(0,150);res.end();return;}
 if(d.event!==events[state])throw Error('Unexpected observation '+String(d.event));
 if(!state){if(!/iPhone.*Mobile\/.*Safari\//.test(d.userAgent))throw Error('The viewer is not Mobile Safari');console.log('Mobile Safari agent',d.userAgent);}
 else if(d.event==='pass'){if(!joined)throw Error('No customer joined');}
 else {if(!joined||!Number.isFinite(d.width)||d.width<300||!Number.isFinite(d.colourCells)||d.colourCells<65)throw Error('Malformed pixel record');console.log('Mobile Safari pixels',JSON.stringify(d));await mark(d.event);}
 state++;res.end('ok');
}
const panelServer=createServer(async(req,res)=>{try{
 const u=new URL(req.url,panel).pathname;if(u==='/qa-observations'&&req.method==='POST')return await observeRequest(req,res);
 if(u==='/qa-observer.js'){res.setHeader('Content-Type','application/javascript');return res.end(probe);}
 const name=path.extname(u)?u.slice(1):'index.html';if(name.includes('..'))throw Error();let data=await fs.readFile(path.join(dir,name));if(name==='index.html')data=data.toString().replace('<head>','<head><script src="/qa-observer.js"></script>');
 res.setHeader('Content-Type',({'.css':'text/css','.js':'application/javascript','.html':'text/html','.svg':'image/svg+xml'})[path.extname(name)]||'application/octet-stream');res.end(data);
}catch(e){if(req.url==='/qa-observations')failed='Observer: '+e.message;res.writeHead(404);res.end();}});
const loopback=(server,port)=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
let browser;
(async()=>{
 await fs.mkdir(run,{recursive:true,mode:0o700});await Promise.all([loopback(apiServer,3000),loopback(signalServer,3001),loopback(panelServer,5173)]);
 const url=panel+'/session/'+code;
 if(process.env.LUME_QA_SIM_DRYRUN==='1'){browser=await webkit.launch();const ctx=await browser.newContext(devices['iPhone 13']);const page=await ctx.newPage();await page.goto(url);console.log('DRY RUN uses Playwright emulation.');}
 else {const udid=process.env.LUME_QA_SIM_UDID;if(!udid||!/^[0-9a-f-]{36}$/i.test(udid))throw Error('Set LUME_QA_SIM_UDID to a booted ephemeral iPhone simulator');execFileSync('xcrun',['simctl','openurl',udid,url],{timeout:30000});console.log('Opened Safari on booted simulator',udid);}
 const until=Date.now()+Number(process.env.LUME_QA_WAIT_MS||300000);let ready=false;
 while(Date.now()<until){if(failed)throw Error(failed);if(!ready&&state>0&&[...io.sockets.sockets.values()].some(s=>s.data.peer.role==='host')){await mark('ready',code);ready=true;}if(state===events.length){await mark('pass');console.log('PASS authenticated room, visible Safari video red/blue/red, monitor only');return;}await delay(200);}
 throw Error('Timed out waiting for '+events[state]+'; room user interface ready='+ready+' client joined='+joined);
})().catch(async e=>{try{await mark('failed',e.message.split('\n')[0]);}catch{}console.error(e.message.split('\n')[0]);process.exitCode=1;}).finally(async()=>{await browser?.close();io.close();for(const s of [apiServer,signalServer,panelServer])s.close();});
