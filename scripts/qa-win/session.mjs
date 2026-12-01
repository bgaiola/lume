import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, createHmac } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const code = 'QA234', id = 'c' + randomBytes(12).toString('hex'), sub = 'c' + randomBytes(12).toString('hex');
const secret = randomBytes(36).toString('hex'), expiresAt = new Date(Date.now()+900000).toISOString();
const driverOrigin='http://127.0.0.1:'+(process.env.QA_CDP_PORT||'9222');
const mode=process.env.QA_MODE || 'window';
const results = [];
await mkdir('qa-evidence',{recursive:true});
async function pass(name, detail) {
  console.log('PASS', name,detail || '');
  results.push({name, detail});
  await writeFile('qa-evidence/results.json',JSON.stringify(results,null,2));
}
async function until(fn, msg, ms=30000) {
  const end = Date.now()+ms; let last;
  do { try { const r = await fn(); if (r) return r; } catch(e){last=e.message;} await wait(250); } while(Date.now()<end);
  throw new Error(msg + (last ? ' (' + last + ')' : ''));
}
function jwt(type) {
  const b64 = v => Buffer.from(JSON.stringify(v)).toString('base64url');
  const body=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub,sessionId:id,sessionCode:code,organizationId:null,type,exp:Math.floor(Date.now()/1000)+900});
  return body+'.'+createHmac('sha256',secret).update(body).digest('base64url');
}
const info = { id,code,hostName:'Técnico de prueba',organizationName:null,status:'WAITING',expiresAt };
async function api(route) {
  const req = route.request(), url = new URL(req.url()), native = url.hostname==='api.lumeapp.es';
  let json;
  const signalingUrl = native ? 'https://signaling.lumeapp.es' : 'http://127.0.0.1:3001';
  if(url.pathname==='/v1/sessions/'+code+'/info') json=info;
  if(url.pathname==='/v1/sessions/'+code+'/join') json={session:{id,code,status:'ACTIVE'},joinToken:jwt('session-join'),signalingUrl,iceServers:[]};
  if(url.pathname==='/v1/sessions/'+code+'/host-token') json={hostToken:jwt('session-host'),hostTokenExpiresAt:expiresAt,joinUrl:'http://127.0.0.1:5173/'+code,signalingUrl,iceServers:[]};
  await route.fulfill({status:req.method()==='OPTIONS'?204:json?200:404,headers:{
    'access-control-allow-origin': req.headers().origin || (native?'http://tauri.localhost':'http://127.0.0.1:5173'),
    'access-control-allow-credentials':'true','access-control-allow-methods':'GET,POST,OPTIONS',
    'access-control-allow-headers':'content-type,authorization','content-type':'application/json'
  },body:req.method()==='OPTIONS'?'':JSON.stringify(json||{})});
}
const reportSecret=randomBytes(24).toString('hex');
let endedReported=false;
const dist = path.resolve('apps/web/dist');
const site = createServer(async(req,res)=>{
  try {
    if(req.url==='/v1/sessions/internal/ended' && req.method==='POST') {
      let body='';
      for await (const chunk of req) body+=chunk;
      const valid=req.headers['x-lume-signaling-secret']===reportSecret && JSON.parse(body).sessionId===id;
      endedReported=endedReported||valid;
      res.writeHead(valid?204:403);
      res.end(); return;
    }
    let file=path.resolve(dist,'.'+new URL(req.url,'http://127.0.0.1').pathname);
    if(!file.startsWith(dist+path.sep) || !path.extname(file)) file=path.join(dist,'index.html');
    const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.svg':'image/svg+xml','.json':'application/json'};
    res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream'});res.end(await readFile(file));
  }catch{res.end('');}
});
await new Promise(r=>site.listen(5173,'127.0.0.1',r));
const signal = spawn(process.execPath,['services/signaling/dist/main.js'],{env:{...process.env,NODE_ENV:'test',JWT_SECRET:secret,LUME_API_PUBLIC_URL:'http://127.0.0.1:5173',SIGNALING_WEBHOOK_SECRET:reportSecret,SIGNALING_CORS_ORIGINS:'http://127.0.0.1:5173',LOG_LEVEL:'info'},stdio:'inherit'});
const focus = (pid) => {
  const role=pid===process.env.QA_APP_PID?'Lume':pid===process.env.QA_WINDOW_PID?'Document':'Other';
  assert.ok(pid && [process.env.QA_APP_PID,process.env.QA_WINDOW_PID,process.env.QA_SECOND_PID].includes(pid));
  execFileSync('powershell.exe',['-NoProfile','-File','scripts/qa-win/front.ps1',role],{stdio:'inherit',windowsHide:true});
};
const localPath = (name)=>path.join(process.env.RUNNER_TEMP,name);
const reportText=async(name)=>readFile(localPath(name),'utf8').catch(()=> '');
const btn=(page,name)=>page.getByRole('button',{name,exact:true});
let webview,chrome,customer,panel;
function observeMedia() {
  const Base=window.RTCPeerConnection;
  window.pilotPeers=[];
  window.RTCPeerConnection=class extends Base {
    constructor(...args){super(...args);window.pilotPeers.push(this);}
  };
  window.qaFrames={started:0,finished:0,errors:0,bytes:0};
  const bridge=window.lumeDesktop || window.__TAURI_INTERNALS__;
  if(bridge){
    const original=bridge.invoke;
    try {
      bridge.invoke=async function(cmd,...args){
        if(cmd!=='share_frame') return original.call(this,cmd,...args);
        window.qaFrames.started++;
        try { const bytes=await original.call(this,cmd,...args);window.qaFrames.finished++;window.qaFrames.bytes=bytes.byteLength??bytes.length;return bytes; }
        catch(e){window.qaFrames.errors++;throw e;}
      };
    } catch{}
  }
}
async function mediaDiagnostics(page) {
  return Promise.race([
    page.evaluate(async()=>{
      const states=await Promise.all((window.pilotPeers||[]).map(async pc=>{
        const reports=Array.from((await pc.getStats()).values());
        const tracks=reports.filter(t=>t.type==='inbound-rtp'||t.type==='outbound-rtp').map(t=>({type:t.type,frame:t.framesEncoded??t.framesDecoded,bytes:t.bytesSent??t.bytesReceived}));
        return {connection:pc.connectionState,ice:pc.iceConnectionState,tracks};
      }));
      return {visibility:document.visibilityState,frames:window.qaFrames,states};
    }),
    wait(1600).then(()=>({timeout:true}))
  ]);
}
try {
  await until(async()=> (await fetch('http://127.0.0.1:3001/health')).ok,'Signaling service startup');
  await until(async()=> (await fetch(driverOrigin+'/json/version')).ok,'Installed WebView2 automation interface',95000);
  await until(async()=> (await reportText('qa-fixture.txt'))==='ready','Synthetic Windows window startup');
  webview=await chromium.connectOverCDP(driverOrigin);
  const context=webview.contexts()[0]; customer=await until(()=>context.pages().find(p=>p.url().includes('tauri.localhost')),'Customer WebView2 document');
  await context.addInitScript(observeMedia);
  await customer.evaluate(observeMedia);
  customer.on('close',()=>console.log('Native webview closed'));
  customer.on('crash',()=>console.log('Native webview crashed'));
  customer.on('pageerror',e=>console.log('Native script error:',e.message.slice(0,200)));
  await context.route('https://*.lumeapp.es/**',r=>r.abort());
  await context.route('https://api.lumeapp.es/**',api);
  await context.route('https://signaling.lumeapp.es/**',r=>r.abort());
  await context.routeWebSocket('wss://signaling.lumeapp.es/**',socket=>{
    const url=new URL(socket.url());const local=new WebSocket('ws://127.0.0.1:3001'+url.pathname+url.search);
    const queue=[];
    socket.onMessage(msg=>{if(local.readyState===1)local.send(msg);else queue.push(msg);});
    local.addEventListener('open',()=>queue.splice(0).forEach(m=>local.send(m)));
    local.addEventListener('message',e=>socket.send(typeof e.data==='string'?e.data:Buffer.from(e.data)));
    local.addEventListener('error',()=>socket.close());
    local.addEventListener('close',()=>socket.close());
    socket.onClose(()=>{if(local.readyState<=1)local.close();});
  });
  chrome=await chromium.launch({channel:'msedge',headless:true});
  const tech=await chrome.newContext({viewport:{width:1360,height:840}});panel=await tech.newPage();
  customer.setDefaultTimeout(16000);panel.setDefaultTimeout(16000);
  await tech.addInitScript(observeMedia);
  await tech.route('**/v1/**',api);
  await tech.addInitScript(({sub,expiresAt})=>{localStorage.setItem('lume-auth',JSON.stringify({version:0,state:{user:{id:sub,name:'QA',email:'qa@example.invalid',organizationId:null},accessToken:'disposable-local-ui',accessTokenExpiresAt:expiresAt}}));},{sub,expiresAt});
  await panel.goto('http://127.0.0.1:5173/session/'+code);
  await panel.getByText('Esperando al cliente...', {exact:true}).waitFor();
  await customer.getByLabel('Código de sesión').fill(code);
  await btn(customer,'Entrar').click();
  const picker=customer.locator('#share-window');
  const option=picker.locator('option').filter({hasText:mode==='display'?'Pantalla completa':'Attended QA fixture'}).first();
  await option.waitFor({state:'attached'});
  const selected=await option.getAttribute('value');
  assert.ok(selected.startsWith(mode+':'));await picker.selectOption(selected);
  await pass('Installed Windows client accepted the code and offered the locally selected '+mode);
  focus(process.env.QA_APP_PID);
  await btn(customer,'Compartir pantalla').focus();
  execFileSync('powershell.exe',['-NoProfile','-File','scripts/qa-win/click-share.ps1',process.env.QA_APP_PID],{stdio:'inherit',windowsHide:true});
  await btn(customer,'Finalizar compartición').waitFor();

  await btn(panel,'Solicitar control').waitFor();
  await pass('Two participants joined the same authenticated signaling room on the test machine');
  for(const p of [customer,panel]) await p.getByRole('button',{name:/Chat de la sesión/}).click();
  for(const [sender,recipient,content] of [[panel,customer,'Prueba técnica'],[customer,panel,'Recibido en Windows']]){
    await sender.getByRole('textbox',{name:'Mensaje'}).fill(content);await btn(sender,'Enviar').click();
    await recipient.getByRole('log').getByText(content,{exact:true}).waitFor();
  }
  await pass('Chat delivered a text message in both directions');
  const position=mode==='display'?await customer.evaluate(()=>[275/screen.width,185/screen.height]):[0.5,0.5];
  console.log('Media before foreground switch',JSON.stringify(await mediaDiagnostics(customer).catch(()=>null)),JSON.stringify(await mediaDiagnostics(panel).catch(()=>null)));
  focus(process.env.QA_WINDOW_PID);
  console.log('Media after foreground switch',JSON.stringify(await mediaDiagnostics(customer).catch(()=>null)),JSON.stringify(await mediaDiagnostics(panel).catch(()=>null)));
  const colors = new Set();
  const sampleVideo=()=>panel.evaluate(([fx,fy])=>{
      const video=document.querySelector('video');
      if(!video || video.readyState<2 || !video.videoWidth) return null;
      const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;
      const ctx=canvas.getContext('2d');ctx.drawImage(video,video.videoWidth*fx,video.videoHeight*fy,1,1,0,0,1,1);
      const [r,g,b]=ctx.getImageData(0,0,1,1).data;
      return {r,g,b,w:video.videoWidth,h:video.videoHeight};
    },position);
  await until(async()=>{
    const sample=await sampleVideo();
    if(sample) {if(sample.r-sample.g>60)colors.add('red'); if(sample.g-sample.r>60)colors.add('green');}
    return colors.size===2 && sample;
  }, 'Both painted colors must reach the technician as decoded WebRTC frames',25000);
  await panel.locator('video').screenshot({path:'qa-evidence/technician-video.png'});
  await pass('Remote video reproduced two changes of colour painted by the native Windows window');
  if (mode==='display') {
    focus(process.env.QA_SECOND_PID);
    await until(async()=>{const p=await sampleVideo();return p && p.b-p.r>90 && p.b-p.g>90;},'Second application must appear on the same display share');
    await pass('Sharing followed the switch to a different Windows application window');
    focus(process.env.QA_WINDOW_PID);
    await until(async()=>{const p=await sampleVideo();return p && Math.max(p.r,p.g)-p.b>60;},'Returned to first window');
  }
  await btn(panel,'Solicitar control').click();
  focus(process.env.QA_APP_PID);
  await btn(customer,'Rechazar').click();
  await btn(panel,'Solicitar control').waitFor();
  await pass('Customer declined remote control');
  await btn(panel,'Solicitar control').click();await btn(customer,'Permitir').click();
  await btn(customer,'Retirar control').waitFor();
  focus(process.env.QA_WINDOW_PID);
  await panel.getByText(/Toca la imagen para hacer clic/).waitFor();
  const video=panel.locator('video');
  const targetPoint=await video.evaluate((v,[x,y])=>{const box=v.getBoundingClientRect();const scale=Math.min(box.width/v.videoWidth,box.height/v.videoHeight);return{x:box.width/2+(x-0.5)*v.videoWidth*scale,y:box.height/2+(y-0.5)*v.videoHeight*scale};},position);
  await video.click({position:targetPoint});await video.press('q');
  await until(async()=> (await reportText('qa-field.txt'))==='q','The selected native Windows application received keyboard input');
  assert.equal(await reportText('qa-click.txt'),'clicked');await pass('With customer consent, mouse click and key reached the selected Windows window');
  focus(process.env.QA_APP_PID);
  await btn(customer,'Retirar control').click();
  await btn(panel,'Solicitar control').waitFor();
  focus(process.env.QA_WINDOW_PID);
  await video.click({position:targetPoint});await video.press('z');await wait(1200);
  assert.equal(await reportText('qa-field.txt'),'q');
  await pass('Revocation prevented further technician keystrokes in the Windows window');
  await btn(panel,'Finalizar sesión').first().click();await customer.getByRole('link',{name:'Volver al inicio'}).click();
  await btn(customer,'Entrar').waitFor();await pass('Technician ended the session; customer returned to enter another code without restarting');
  await until(()=>endedReported,'The local API should receive the correct signed session termination');
  await pass('The local API acknowledged the session-ended report for the same test session');
} catch(error) {
  for (const [k,p] of [['native',customer],['technician',panel]]) if(p) console.log('Media at failure',k,JSON.stringify(await mediaDiagnostics(p).catch(()=>({unavailable:true}))));
  try {focus(process.env.QA_APP_PID)} catch{}
  console.log('App alive before evidence collection:',(()=>{try{process.kill(Number(process.env.QA_APP_PID),0);return true;}catch{return false;}})());
  console.log(execFileSync('powershell',['-NoProfile','-Command',"$since=(Get-Date).AddMinutes(-4); Get-Process -Id "+Number(process.env.QA_APP_PID)+" -ErrorAction SilentlyContinue|Select Name,Responding,HasExited; Get-WinEvent -FilterHashtable @{LogName='Application';StartTime=$since;Id=1000,1001,1002} -ErrorAction SilentlyContinue|ForEach-Object {$_.Message -split '\n'|Select-Object -First 8}; exit 0"],{encoding:'utf8',windowsHide:true}));
  for(const [label,p] of [['customer',customer],['tech',panel]]) if(p) {
    console.error(label,(await p.locator('body').innerText({timeout:3000}).catch(()=> '')).slice(0,2000));
    await p.screenshot({path:'qa-evidence/'+label+'.png',timeout:4000}).catch(()=>{});
  }
  throw error;
} finally {
  if(chrome) await chrome.close(); if(webview) await webview.close();
  signal.kill();site.close();
}
