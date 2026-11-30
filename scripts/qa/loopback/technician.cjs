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
 else if(u==='/v1/sessions/'+code+'/join' && req.method==='POST'){data={joinToken:guest,session:info,iceServers,signalingUrl:signal};joined=true;void mark("customer-joined");}
 else if(u==='/health')data={ok:true};
 else {res.writeHead(404);return res.end();}
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));
});
const signalServer=createServer();const io=new Server(signalServer,{cors:{origin:[...devOrigins],credentials:true},transports:['websocket','polling']});
io.use((socket,next)=>{try{socket.data.peer=authenticatePeer(socket.handshake.auth,secret);next();}catch{next(new Error('invalid local credential'));}});
io.on('connection',socket=>registerSocketHandlers(io,socket,rooms,log,{async reportEnded(){}}));
const dir=process.env.LUME_QA_PANEL_DIST || path.join(root,'apps/web/dist');
const panelServer=createServer(async(req,res)=>{try{const u=new URL(req.url,panel).pathname;const name=path.extname(u)?u.slice(1):'index.html';if(name.includes('..'))throw Error();const b=await fs.readFile(path.join(dir,name));res.setHeader('Content-Type',({'.css':'text/css','.js':'application/javascript','.html':'text/html','.svg':'image/svg+xml'})[path.extname(name)]||'application/octet-stream');res.end(b);}catch{res.writeHead(404);res.end();}});
const loopback=(server,port)=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
const mark=async(name,value='ok')=>fs.writeFile(path.join(run,name),value+'\n',{mode:0o600});
let browser;
(async()=>{
 await fs.mkdir(run,{recursive:true,mode:0o700});
 await Promise.all([loopback(apiServer,3000),loopback(signalServer,3001),loopback(panelServer,5173)]);
 browser=await webkit.launch();const ctx=await browser.newContext(devices['iPhone 13']);
 await ctx.route('**/*',r=>['localhost','127.0.0.1','[::1]'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 await ctx.addInitScript(({id,expiresAt})=>localStorage.setItem('lume-auth',JSON.stringify({version:0,state:{user:{id,email:'qa@example.invalid'},accessToken:'qa-viewer',accessTokenExpiresAt:expiresAt}})),{id,expiresAt});
 const p=await ctx.newPage();await p.goto(panel+'/session/'+code);await p.getByRole('button',{name:'Copiar código'}).waitFor();const hostOn=()=>[...io.sockets.sockets.values()].some(s=>s.data.peer.role==='host');
 for(let i=0;i<100&&!hostOn();i++)await new Promise(r=>setTimeout(r,100));if(!hostOn())throw new Error('Missing loopback host socket');
 console.log('QA WebKit',browser.version(),'awaiting source');await mark('ready',code);
 let previous=null;
 for (const [colour, marker] of [['red','red-seen'],['blue','blue-seen'],['red','red-returned']]) {
  const frame=(await (await p.waitForFunction(({colour,previous})=>{const video=document.querySelector('video');if(!video||video.paused||video.readyState<2||video.videoWidth<300||getComputedStyle(video).opacity!=='1')return false;
   const canvas=document.createElement('canvas');canvas.width=48;canvas.height=32;const c=canvas.getContext('2d');c.drawImage(video,0,0,48,32);const pixels=c.getImageData(0,0,48,32).data;const hits=[];
   for(let i=0;i<pixels.length;i+=4){const [r,g,b]=pixels.subarray(i,i+3);if(colour==='red'?r>125&&r>1.75*g&&r>1.65*b:b>130&&b>1.7*r&&b>1.35*g)hits.push(i/4);}
   if(hits.length<65 || (previous && hits.filter(p=>previous.includes(p)).length<50))return false;
   return {width:video.videoWidth,height:video.videoHeight,frames:video.getVideoPlaybackQuality?.().totalVideoFrames,hits};
  },{colour,previous},{timeout: Number(process.env.LUME_QA_WAIT_MS||120000)})).jsonValue());
  previous=frame.hits;console.log('QA validated',colour,JSON.stringify({width:frame.width,height:frame.height,frames:frame.frames,colourCells:frame.hits.length}));await mark(marker);
 }
 if(!joined)throw new Error('Customer never joined');const control=p.getByRole('button',{name:'Solicitar control'});await control.waitFor();if(!await control.isDisabled())throw new Error('Monitor incorrectly offers manual input');
 await mark('pass');console.log('PASS WebKit actually decoded red then blue then red in the same monitor region; monitor view-only');
})().catch(async e=>{try{await mark('failed',e.message.split('\n')[0])}catch{}console.error('QA failure',e.message.split('\n')[0]);process.exitCode=1;}).finally(async()=>{await browser?.close();io.close();for(const server of [apiServer,signalServer,panelServer])server.close();});
