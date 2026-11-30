/* Disposable CI only. Run from the built Lume checkout, with a locally configured QA .app. */
const {createRequire}=require('node:module');
const {createServer}=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const root=process.cwd();
const fromRoot=createRequire(path.join(root,'package.json'));
const fromSignal=createRequire(path.join(root,'services/signaling/package.json'));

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
 else if(u==='/v1/sessions/'+code+'/end' && req.method==='POST')data={ended:true};
 else {res.writeHead(404);return res.end();}
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));
});
const signalServer=createServer();const io=new Server(signalServer,{cors:{origin:[...devOrigins],credentials:true},transports:['websocket','polling']});
io.use((socket,next)=>{try{socket.data.peer=authenticatePeer(socket.handshake.auth,secret);next();}catch{next(new Error('invalid local credential'));}});
io.on('connection',socket=>registerSocketHandlers(io,socket,rooms,log,{async reportEnded(){}}));
const dir=process.env.LUME_QA_PANEL_DIST || path.join(root,'apps/web/dist');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');

const media={'.html':'text/html','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
const seed="localStorage.setItem('lume-auth',"+JSON.stringify(JSON.stringify({version:0,state:{user:{id,email:'qa@example.invalid'},accessToken:'qa-viewer',accessTokenExpiresAt:expiresAt}}))+");";
function inspect(){
 const stage=document.querySelector('[aria-label="Visor de la sesión"]');
 if(!stage)return;
 const b=(stage.closest('.room-layout')||stage).getBoundingClientRect();
 const box=document.querySelector('video')?.getBoundingClientRect();
 const immersive=[...document.querySelectorAll('button')].some(e=>e.textContent.includes('Salir de pantalla completa'));
 if(immersive && box && Math.abs(b.top)<4 && b.width>=innerWidth*.96 && b.height>=innerHeight*.9 && box.width>200 && box.height>140 && !sessionStorage.getItem('qa-immersive')){
   sessionStorage.setItem('qa-immersive','ok');
   fetch('/qa-marker/immersive',{method:'POST',body:JSON.stringify({height:Math.round(b.height),viewport:innerHeight,userAgent:navigator.userAgent})});
 }
}
async function content(req,res,role){
 try{
   const url=new URL(req.url,panel);
   if(role==='host'&&url.pathname==='/qa-safe-observation'&&req.method==='POST'){
     if(req.headers.origin!==panel){res.writeHead(403);res.end();return;}
     let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>900)throw Error('Large observation');}
     const d=JSON.parse(raw);
     if(!['open','video','chat','host-checked','failed'].includes(d.step))throw Error('Unexpected observation');
     if(d.step==='open'&&!/iPhone.*Mobile.*Safari/.test(d.ua))throw Error('Expected Mobile Safari');
     console.log('Safari UI observation',JSON.stringify(d));
     if(d.step==='failed'||d.step==='host-checked')await fs.writeFile(path.join(run,d.step),'ok');
     res.end('ok');return;
   }
   if(role==='host'&&req.method==='POST'&&url.pathname.startsWith('/qa-marker/')){
 const key=url.pathname.split('/').pop();
 if(key!=='immersive'||req.headers.origin!==panel){res.writeHead(403);res.end();return;}
 let data='';for await(const chunk of req){data+=chunk;if(data.length>800){res.writeHead(413);res.end();return;}}
 const result=JSON.parse(data);
 if(!Number.isFinite(result.height)||result.height<200||!Number.isFinite(result.viewport)||result.height<result.viewport*.9){res.writeHead(400);res.end();return;}
 console.log('Safari viewer fullscreen',JSON.stringify(result));await fs.writeFile(path.join(run,key),'ok');res.end('ok');return;
 }
 if(req.method!=='GET'){res.writeHead(405);res.end();return;}
   if(url.pathname==='/qa-startup.js' && role==='host'){res.setHeader('content-type','application/javascript');res.end(seed+';setInterval('+inspect.toString()+',120);'+await fs.readFile(path.join(__dirname,'observe-safari.js'),'utf8'));return;}
   let name=url.pathname.slice(1);
   if(role==='customer'&&!name.startsWith('support/')){res.writeHead(404);res.end();return;}
   if(!path.extname(name))name='index.html';
   if(name.includes('..')||name.includes('\\'))throw Error();
   let data=await fs.readFile(path.join(dir,name));
   if(role==='host'&&name==='index.html')data=data.toString().replace('<head>','<head><script src="/qa-startup.js"></script>');
   res.setHeader('content-type',media[path.extname(name)]||'application/octet-stream');res.end(data);
 }catch{res.writeHead(404);res.end();}
}
const loopback=(server,port)=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
(async()=>{
 await fs.mkdir(run,{recursive:true,mode:0o700});
 await Promise.all([loopback(apiServer,3000),loopback(signalServer,3001),loopback(createServer((q,s)=>content(q,s,'host')),5173),loopback(createServer((q,s)=>content(q,s,'customer')),5174)]);
 await fs.writeFile(path.join(run,'server-ready'),'ok');
 const deadline=Date.now()+240000;
 while(Date.now()<deadline){
   if([...io.sockets.sockets.values()].some(s=>s.data.peer.role==='host')){
     await fs.writeFile(path.join(run,'ready'),code);
     break;
   }
   await delay(120);
 }
})().catch(e=>{console.error('QA fixture:',e.message);process.exit(1)});
