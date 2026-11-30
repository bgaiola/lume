const { chromium } = require('playwright-core');
const { execFileSync } = require('node:child_process');
const { readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const assert = require('node:assert/strict');

async function ready(check, seconds) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await wait(300);
  }
  throw Error('Timed out waiting for Windows test state');
}
async function front(pid) {
  assert.ok(/^\d+$/.test(pid));
  const role = pid === process.env.LUME_TEST_DOC_PID ? 'Document' : 'Lume';
  execFileSync('powershell.exe', ['-NoProfile','-File',join(__dirname,'front-window.ps1'),role], {stdio:'inherit',windowsHide:true});
}
(async () => {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.platform, 'win32');
  const invite = process.env.LUME_WINDOWS_TEST_INVITE;
  assert.match(invite || '', /^[A-Z2-9]{5}$/);
  await ready(async () => {
    try { return (await fetch('http://127.0.0.1:9471/json/version')).ok; } catch { return false; }
  }, 45);
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9471');
  try {
    const page = await ready(() => browser.contexts().flatMap(c => c.pages())
      .find(p => /tauri\.localhost\/support\//.test(p.url())), 30);
    page.setDefaultTimeout(45000);
    const button = name => page.getByRole('button', {name, exact:true});
    await front(process.env.LUME_TEST_APP_PID);
    await page.getByLabel('Código de sesión').fill(invite);
    page.on('response', r => { if (new URL(r.url()).hostname === 'api.lumeapp.es') console.log('Support API response:', r.status()); });
    page.on('requestfailed', r => console.log('Connection failed:', new URL(r.url()).hostname, r.failure()?.errorText));
    await button('Entrar').click();
    const picker = page.locator('#share-window');
    try {
      await picker.waitFor({timeout:20000});
    } catch(e) {
      console.log('Support screen:', (await page.locator('h1, [role=alert]').allTextContents()).join(' ').replaceAll(invite,'[test invite]').slice(0,240));
      throw e;
    }
    await button('Actualizar lista').click();
    const title = 'LUME QA blank test document';
    const option = page.locator('#share-window option').filter({hasText:title});
    await option.first().waitFor({state:'attached'});
    assert.equal(await option.count(), 1);
    await page.locator('#share-window').selectOption(await option.first().getAttribute('value'));
    const dbg = await page.context().newCDPSession(page);
    dbg.on('Debugger.paused', async ev => {
      if (ev.data) console.log('Share exception:', String(ev.data.description || ev.data.value || ev.data.type).split('\n')[0].slice(0,180));
      await dbg.send('Debugger.resume').catch(() => {});
    });
    await dbg.send('Debugger.enable');
    await dbg.send('Debugger.setPauseOnExceptions', {state:'all'});
    await front(process.env.LUME_TEST_APP_PID);
    console.log('Desktop capabilities:', await page.evaluate(()=>({focus:document.hasFocus(),secure:isSecureContext, uuid:!!crypto.randomUUID,stream:!!HTMLCanvasElement.prototype.captureStream})));
    await button('Compartir pantalla').focus();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()),'Compartir pantalla');
    execFileSync('powershell.exe', ['-NoProfile','-File',join(__dirname,'click-share.ps1'),process.env.LUME_TEST_APP_PID], {stdio:'inherit',windowsHide:true});
    try {
      await button('Finalizar compartición').waitFor({timeout:20000});
    } catch(e) {
      console.log('Share screen:',(await page.locator('h1,[role=alert]').allTextContents()).join(' ').slice(0,240));
      throw e;
    } finally {await dbg.detach();}
    await front(process.env.LUME_TEST_DOC_PID);
    await page.getByRole('status').filter({hasText:'Pantalla compartida'}).waitFor();
    console.log('Native client connected with a selected synthetic document.');

    const decide = async label => {
      await button(label).waitFor();
      await front(process.env.LUME_TEST_APP_PID);
      await button(label).click();
    };
    await decide('Rechazar');
    await decide('Permitir');
    await button('Retirar control').waitFor();
    console.log('Remote control approved in the foreground LUME window.');
    await front(process.env.LUME_TEST_DOC_PID);
    const clicked = join(process.env.RUNNER_TEMP,'lume-test-click');
    const typed = join(process.env.RUNNER_TEMP,'lume-test-text');
    try { await ready(() => existsSync(clicked) && existsSync(typed) && readFileSync(typed,'utf8') === 'w', 50); } catch (err) { console.log('Fixture received click:', existsSync(clicked), 'expected character:', existsSync(typed) && readFileSync(typed,'utf8')==='w'); throw err; }
    console.log('Actual test document received the technician click and the expected character.');
    await front(process.env.LUME_TEST_APP_PID);
    await button('Retirar control').click();
    await decide('Permitir');
    await front(process.env.LUME_TEST_DOC_PID);
    await decide('Permitir');
    await button('Detener grabación').waitFor();
    await front(process.env.LUME_TEST_DOC_PID);
    await wait(4000);
    await front(process.env.LUME_TEST_APP_PID);
    await button('Detener grabación').click();
    await button('Finalizar compartición').click();
    await page.getByText('Sesión finalizada.', {exact:true}).waitFor();
    console.log('Client revoked control, consented to capture and recording, and ended the session.');
  } finally { await browser.close(); }
})().catch(err => {
  const msg = String(err.message).replaceAll(process.env.LUME_WINDOWS_TEST_INVITE || '*****', '[test invite]');
  console.error(msg.slice(0,1600)); process.exitCode=1;
});
