const { createRequire } = require('node:module');
const { chromium, webkit } = createRequire(require('node:path').resolve('package.json'))('playwright-core');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const work = process.env.LUME_MONITOR_WORK || '/tmp/lume-monitor-qa';
const record = async name => fs.writeFile(path.join(work,name), 'ok');
async function marker(name) {
  for (let i=0;i<1200;i++){
    try {return await fs.readFile(path.join(work,name),'utf8');} catch(e){if(e.code!=='ENOENT')throw e;}
    await wait(100);
  }
  throw Error('Timed out waiting for '+name);
}
(async()=>{
  const browser = process.env.LUME_SENDER_ENGINE==='chromium' ? await chromium.launch({executablePath:process.env.LUME_TEST_CHROME}) : await webkit.launch();
  try{
    const context=await browser.newContext();
    const local=u=>['localhost','127.0.0.1','[::1]'].includes(new URL(u).hostname);
    await context.route('**/*',r=>local(r.request().url())?r.continue():r.abort());
    await context.routeWebSocket('**/*',r=>local(r.url())?r.connectToServer():r.close());
    await context.addInitScript(()=>{
      let image;let session;let granted=false;
      window.qaInput={clicks:0,correctKey:false};
      window.lumeDesktop={async invoke(command,args){
        if(command==='share_windows')return [];
        if(command==='share_displays') return [{id:27,title:'Monitor de pruebas'}];
        if(command==='begin_display_share'){if(args.displayId!==27||!args.session)throw Error('Missing consent');session=args.session;return;}
        if(command==='share_frame'){
          if(!session||session!==args.session)throw Error('No active consent');
          if(!image){const c=document.createElement('canvas');c.width=640;c.height=360;const ctx=c.getContext('2d');ctx.fillStyle='rgb(191,29,55)';ctx.fillRect(0,0,640,360);image=(await(await new Promise(resolve=>c.toBlob(resolve,'image/jpeg'))).arrayBuffer());}return image;
        }
        if(command==='grant_control'){if(!session||session!==args.session)throw Error('Missing local approval');granted=true;return;}
        if(command==='revoke_control'){granted=false;return;}
        if(command==='manual_input'){
          if(!granted||session!==args.session)throw Error('Input without current approval');
          const event=args.event;if(event.kind==='click')window.qaInput.clicks++;
          if(event.kind==='key'&&event.key==='ñ')window.qaInput.correctKey=true;
          return;
        }
        if(command==='end_share'){granted=false;session=null;return;}
        throw Error('Unexpected native call '+command);
      }};
    });
    const room=(await marker('ready')).trim();
    const page=await context.newPage();page.setDefaultTimeout(22000);
    await page.goto('http://127.0.0.1:5174/support/index.html');
    await page.getByLabel('Código de sesión').fill(room);
    await page.getByRole('button',{name:'Entrar',exact:true}).click();
    await page.locator('#share-window').selectOption('display:27');
    await page.getByRole('button',{name:'Compartir pantalla'}).click();
    await page.getByRole('button',{name:'Finalizar compartición'}).waitFor();
    await record('customer-sharing');
    const chat=page.getByText('Chat de la sesión',{exact:false}).first();
    if(!(await page.getByLabel('Mensaje',{exact:true}).isVisible()))await chat.click();
    await page.getByText('Hola desde Safari QA',{exact:true}).waitFor({timeout:220000});
    await page.getByLabel('Mensaje',{exact:true}).fill('Recibido en el Mac QA');
    await page.getByRole('button',{name:'Enviar',exact:true}).click();
    await record('customer-replied');
    await page.getByRole('button',{name:'Permitir',exact:true}).click({timeout:220000});
    await page.waitForFunction(()=>window.qaInput.clicks===1&&window.qaInput.correctKey,null,{timeout:100000});
    await page.getByRole('button',{name:'Retirar control',exact:true}).click();
    console.log('PASS the approved screen received one pointer click and the letter ñ in its test input sink.');
    await record('customer-input-passed');
    await marker('host-checked');
    await page.getByRole('button',{name:'Finalizar compartición'}).click();
    await page.getByText('Volver al inicio',{exact:true}).click();
    const code=page.getByLabel('Código de sesión');
    await code.waitFor();assert.equal(await code.inputValue(),'');
    assert.equal(new URL(page.url()).pathname,'/support/index.html');assert.equal(new URL(page.url()).search,'');
    await code.fill('QR3A2');assert.equal(await code.inputValue(),'QR3A2');
    console.log('PASS Mac customer WebKit accepted a message, replied, ended, returned to /support/index.html and accepted a second code.');
    await record('customer-passed');
  } finally {await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
