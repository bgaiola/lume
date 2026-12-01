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
const reportSecret=randomBytes(24).toString('hex');
let endedReported=false;
const service=createServer(async(req,res)=>{
  const origin=req.headers.origin||'http://tauri.localhost';
  if (!['http://tauri.localhost','https://tauri.localhost','http://127.0.0.1:5173','http://localhost:5173'].includes(origin)) {res.writeHead(403);res.end();return;}
  const headers={'access-control-allow-origin':origin,'access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-credentials':'true','access-control-allow-headers':'content-type,authorization','content-type':'application/json'};
  let json;
  const signalingUrl='http://localhost:3001';
  if (req.url==='/v1/sessions/'+code+'/info') json=info;
  if (req.url==='/v1/sessions/'+code+'/join') json={session:{id,code,status:'ACTIVE'},joinToken:jwt('session-join'),signalingUrl,iceServers:[]};
  if (req.url==='/v1/sessions/'+code+'/host-token') json={hostToken:jwt('session-host'),hostTokenExpiresAt:expiresAt,joinUrl:'http://localhost:5173/'+code,signalingUrl,iceServers:[]};
  if (req.url==='/v1/sessions/internal/ended' && req.method==='POST') {
    let body=''; for await (const chunk of req) body+=chunk;
    const valid=req.headers['x-lume-signaling-secret']===reportSecret && JSON.parse(body).sessionId===id;
    endedReported=endedReported||valid; res.writeHead(valid?204:403);res.end();return;
  }
  res.writeHead(req.method==='OPTIONS'?204:json?200:404,headers);
  res.end(req.method==='OPTIONS'?'':JSON.stringify(json||{}));
});
await new Promise(r=>service.listen(3000,'127.0.0.1',r));
const dist = path.resolve('apps/web/dist');
const site = createServer(async(req,res)=>{
  try {
    let file=path.resolve(dist,'.'+new URL(req.url,'http://127.0.0.1').pathname);
    if(!file.startsWith(dist+path.sep) || !path.extname(file)) file=path.join(dist,'index.html');
    const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.svg':'image/svg+xml','.json':'application/json'};
    res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream'});res.end(await readFile(file));
  }catch{res.end('');}
});
await new Promise(r=>site.listen(5173,'127.0.0.1',r));
const signal = spawn(process.execPath,['services/signaling/dist/main.js'],{env:{...process.env,NODE_ENV:'test',JWT_SECRET:secret,LUME_API_PUBLIC_URL:'http://127.0.0.1:3000',SIGNALING_WEBHOOK_SECRET:reportSecret,SIGNALING_CORS_ORIGINS:'http://127.0.0.1:5173',LOG_LEVEL:'info'},stdio:'inherit'});
const focus = (pid) => {
  const role=pid===process.env.QA_APP_PID?'Lume':pid===process.env.QA_WINDOW_PID?'Document':'Other';
  assert.ok(pid && [process.env.QA_APP_PID,process.env.QA_WINDOW_PID,process.env.QA_SECOND_PID].includes(pid));
  execFileSync('powershell.exe',['-NoProfile','-File','scripts/qa-win/front.ps1',role],{stdio:'inherit',windowsHide:true});
};
const localPath = (name)=>path.join(process.env.RUNNER_TEMP,name);
const reportText=async(name)=>readFile(localPath(name),'utf8').catch(()=> '');
const btn=(page,name)=>page.getByRole('button',{name,exact:true});
const gui = (action, text) => new Promise((resolve,reject)=>{
  const driver=spawn('powershell.exe',['-NoProfile','-File','scripts/qa-win/customer-uia.ps1',action,...(text?[text]:[])],{stdio:'inherit',windowsHide:true,timeout:45000});
  driver.on('error',reject);driver.on('exit',code=>code===0?resolve():reject(new Error('Customer UI action failed: '+action)));
});
let chrome,panel;
try {
  await until(async()=> (await fetch('http://127.0.0.1:3001/health')).ok,'Signaling service startup');
  await until(async()=> (await reportText('qa-fixture.txt'))==='ready','Synthetic Windows window startup');
  chrome=await chromium.launch({channel:'msedge',headless:true});
  const tech=await chrome.newContext({viewport:{width:1360,height:840}});panel=await tech.newPage();
  panel.setDefaultTimeout(16000);
  await tech.addInitScript(({sub,expiresAt})=>{localStorage.setItem('lume-auth',JSON.stringify({version:0,state:{user:{id:sub,name:'QA',email:'qa@example.invalid',organizationId:null},accessToken:'disposable-local-ui',accessTokenExpiresAt:expiresAt}}));},{sub,expiresAt});
  await panel.goto('http://127.0.0.1:5173/session/'+code);
  await panel.getByText('Esperando al cliente...', {exact:true}).waitFor();
  await gui('Join');
  await gui('Choose');
  await pass('Windows customer entered code and locally chose the entire monitor on the released UI');
  await gui('Share');
  await btn(panel,'Solicitar control').waitFor();
  await pass('Two participants joined from separate programs on Windows 11');
  await panel.getByRole('button',{name:/Chat de la sesión/}).click();
  await gui('Press','Chat de la sesión');
  await panel.getByRole('textbox',{name:'Mensaje'}).fill('Prueba tecnica');
  await btn(panel,'Enviar').click();
  await gui('Wait','Prueba tecnica');
  await gui('Type','Recibido en Windows');
  await gui('Press','Enviar');
  await panel.getByRole('log').getByText('Recibido en Windows',{exact:true}).waitFor();
  await pass('Chat delivered a text message in both directions');
  const position=[275/Number(process.env.QA_DISPLAY_WIDTH),185/Number(process.env.QA_DISPLAY_HEIGHT)];
  focus(process.env.QA_WINDOW_PID);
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
  await gui('Press','Rechazar');
  await btn(panel,'Solicitar control').waitFor();
  await pass('Customer declined remote control');
  await btn(panel,'Solicitar control').click();await gui('Press','Permitir');
  await gui('Wait','Retirar control');
  focus(process.env.QA_WINDOW_PID);
  await panel.getByText(/Toca la imagen para hacer clic/).waitFor();
  const video=panel.locator('video');
  const targetPoint=await video.evaluate((v,[x,y])=>{const box=v.getBoundingClientRect();const scale=Math.min(box.width/v.videoWidth,box.height/v.videoHeight);return{x:box.width/2+(x-0.5)*v.videoWidth*scale,y:box.height/2+(y-0.5)*v.videoHeight*scale};},position);
  await video.click({position:targetPoint});await video.press('q');
  await until(async()=> (await reportText('qa-field.txt'))==='q','The selected native Windows application received keyboard input');
  assert.equal(await reportText('qa-click.txt'),'clicked');await pass('With customer consent, mouse click and key reached the selected Windows window');
  await gui('Press','Retirar control');
  await btn(panel,'Solicitar control').waitFor();
  focus(process.env.QA_WINDOW_PID);
  await video.click({position:targetPoint});await video.press('z');await wait(1200);
  assert.equal(await reportText('qa-field.txt'),'q');
  await pass('Revocation prevented further technician keystrokes in the Windows window');
  await btn(panel,'Finalizar sesión').first().click();await gui('Press','Volver al inicio');
  await gui('Wait','Entrar');await pass('Technician ended the session; customer returned to enter another code without restarting');
  await until(()=>endedReported,'The local API should receive the correct signed session termination');
  await pass('The local API acknowledged the session-ended report for the same test session');
} catch(error) {
  try {await gui('Snapshot');} catch{}
  if(panel) console.log('Technician', (await panel.locator('body').innerText({timeout:3000}).catch(()=> '')).slice(0,1200));
  throw error;
} finally {
  if(chrome) await chrome.close();
  signal.kill();site.close();service.close();
}
