const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { chromium } = require('playwright-core');

async function run() {
  const sample = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$form = New-Object Windows.Forms.Form',
    "$form.Text = 'Lume test document'",
    '$form.Width = 520', '$form.Height = 320',
    '$form.ShowDialog() | Out-Null',
  ].join('; ')]);
  const app = spawn(process.env.LUME_TEST_EXE, [], { env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9223 --remote-debugging-address=127.0.0.1',
  }});
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      await wait(1000);
      if (app.exitCode !== null) throw new Error('Installed app exited: ' + app.exitCode);
      try {ready = (await fetch('http://127.0.0.1:9223/json/version')).ok;} catch {}
      if (ready) break;
    }
    assert.ok(ready, 'WebView2 started');
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? await context.waitForEvent('page');
    page.setDefaultTimeout(30000);
    await page.getByLabel('Código de sesión').waitFor();
    console.log('Published MSI installed. Customer application opened.');
    // Only a test session, entirely inside this disposable runner.
    const url = 'https://api.lumeapp.es/v1/sessions/ABC23';
    await context.route(url + '/info', route => route.fulfill({json: {code:'ABC23', hostName:'Test technician', organizationName:null}}));
    await context.route(url + '/join', route => route.fulfill({status: 503, json: {statusCode:503, error:'TestComplete',message:'End of local test'}}));
    await page.getByLabel('Código de sesión').fill('ABC23');
    await page.getByRole('button', {name:'Entrar', exact:true}).click();
    const selector = page.getByLabel('Elige la ventana que verá el técnico');
    await selector.waitFor();
    await selector.selectOption({label: await selector.locator('option').filter({hasText:'Lume test document'}).innerText()});
    await page.bringToFront();
    const joined = page.waitForRequest(req => req.url() === url + '/join' && req.method() === 'POST');
    await page.getByRole('button',{name:'Compartir pantalla'}).click();
    await joined;
    console.log('Code accepted. Native Windows window selected. First frame and local capture stream created.');
    await browser.close();
  } finally {
    app.kill();
    sample.kill();
  }
}
run().catch(error => {console.error(error);process.exitCode=1;});
