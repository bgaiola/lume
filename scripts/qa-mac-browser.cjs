const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');

(async () => {
  const code = process.env.LUME_TEST_INVITE;
  assert.ok(/^[2-9A-Z]{5}$/.test(code));
  const chrome = await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try {
    const page = await chrome.newPage();
    await page.addInitScript(() => {
      // The test can only share this synthetic canvas, never the runner desktop.
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => {
        const canvas = document.createElement('canvas');
        canvas.width=432; canvas.height=240;
        const draw = () => {
          const ctx=canvas.getContext('2d'); ctx.fillStyle='#195e49';ctx.fillRect(0,0,432,240);
          ctx.fillStyle='#fff';ctx.fillText('Synthetic test ' + Math.floor(performance.now()),12,18);
        };
        draw();
        const stream=canvas.captureStream(6);
        const timer=setInterval(draw,160);
        window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
        return stream;
      }});
    });
    await page.goto('https://lumeapp.es');
    await page.getByLabel('Código de sesión').fill(code);
    await page.getByRole('button',{name:'Entrar',exact:true}).click();
    await page.getByRole('button',{name:'Compartir pantalla',exact:true}).click();
    await page.getByRole('heading',{name:'Pantalla compartida',exact:true}).waitFor({timeout:45000});
    await wait(3000);
    await page.getByRole('button',{name:'Finalizar compartición',exact:true}).click();
    await page.getByText('Sesión finalizada.',{exact:true}).waitFor();
    console.log('Apple Silicon Chrome joined the public technician, streamed the test image and ended sharing.');
  } finally { await chrome.close(); }
})().catch(err=>{console.error(err.message.replaceAll(process.env.LUME_TEST_INVITE || 'never','[test]')); process.exitCode=1;});
