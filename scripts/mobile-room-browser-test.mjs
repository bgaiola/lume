// Run against a disposable local Lume stack with its local TURN server reachable.
// LUME_TEST_MAIL_LOG=/path/to/local-api.log node scripts/mobile-room-browser-test.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, devices, webkit } from 'playwright-core';
import { checkMobileControl } from '../apps/web/test/mobile-viewer-actions.mjs';

const mailLog = process.env.LUME_TEST_MAIL_LOG;
if (!mailLog) throw new Error('Set LUME_TEST_MAIL_LOG to a disposable local API log.');
const panelUrl = new URL(process.env.LUME_TEST_PANEL_URL ?? 'http://localhost:5173');
function isLocal(address) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address).hostname);
}
assert.ok(isLocal(panelUrl), 'This test uses a local stack only.');

async function openTestSignIn(page) {
  const email = 'room-' + crypto.randomUUID() + '@example.invalid';
  await page.goto(new URL('/login', panelUrl).href);
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByRole('button', { name: 'Enviar correo de acceso' }).tap();
  for (let attempt = 0; attempt < 50; attempt++) {
    const lines = (await readFile(mailLog, 'utf8'))
      .split('\n')
      .filter((line) => line.includes(email));
    const link = lines.join(' ').match(/https?:\/\/[^\s"']+\/auth\/callback\?token=[\w.-]+/)?.[0];
    if (link) {
      assert.equal(new URL(link).origin, panelUrl.origin);
      await page.goto(link);
      await page.getByRole('button', { name: 'Entrar en Lume' }).tap();
      await page.waitForURL('**/dashboard');
      return;
    }
    await delay(150);
  }
  throw new Error('No mail for this test account in the local test mailbox.');
}

function installCaptureFixture() {
  // Simulate the OS capture bridge. Encoding JPEG, painting the app canvas, encoding
  // and decoding WebRTC and presenting the remote video all run in the real browsers.
  window.testWindow = {
    colour: '#00c040',
    failOnce: false,
    failedReads: 0,
    holdRecovery: false,
    privateWindow: false,
    starts: [],
    ends: [],
    actions: [],
  };
  window.lumeDesktop = {
    async invoke(command, args) {
      const capture = window.testWindow;
      if (['grant_control', 'manual_input', 'revoke_control'].includes(command)) {
        capture.actions.push({ command, ...args });
        return;
      }
      if (command === 'share_displays')
        return [
          { id: 11, title: 'Primer monitor' },
          { id: 27, title: 'Segundo monitor' },
        ];
      if (command === 'begin_display_share' || command === 'begin_share') {
        capture.starts.push({ command, ...args });
        return;
      }
      if (command === 'end_share') capture.ends.push(args.session);
      if (command === 'share_windows') return [{ id: 19, title: 'Prueba', app: 'Lume QA' }];
      if (command !== 'share_frame') return;
      if (capture.privateWindow && capture.starts.at(-1)?.command === 'begin_share')
        return new ArrayBuffer(0);
      if (window.testWindow.failOnce) {
        window.testWindow.failOnce = false;
        window.testWindow.failedReads++;
        throw new Error('Window capture failed');
      }
      if (window.testWindow.holdRecovery) {
        await new Promise((resolve) => {
          window.testWindow.resume = resolve;
        });
      }
      const source = document.createElement('canvas');
      source.width = 640;
      source.height = 360;
      const context = source.getContext('2d');
      context.fillStyle = window.testWindow.colour;
      context.fillRect(0, 0, source.width, source.height);
      const jpeg = await new Promise((resolve) => source.toBlob(resolve, 'image/jpeg'));
      return jpeg.arrayBuffer();
    },
  };
  // A customer may connect before the first video packet arrives. Let the real
  // connection negotiate with a live track that initially produces no frames.
  const addTrack = RTCPeerConnection.prototype.addTrack;
  RTCPeerConnection.prototype.addTrack = function (track, ...streams) {
    if (track.kind !== 'video') return addTrack.call(this, track, ...streams);
    const silent = new MediaStreamTrackGenerator({ kind: 'video' });
    const sender = addTrack.call(this, silent, ...streams);
    window.testWindow.peer = this;
    window.testWindow.sendFrames = async () => {
      await sender.replaceTrack(track);
      silent.stop();
    };
    return sender;
  };
}

async function expectVisibleFrame(page, colour) {
  await page.waitForFunction(
    (expected) => {
      const video = document.querySelector('video');
      if (
        !video ||
        video.videoWidth !== 640 ||
        video.videoHeight !== 360 ||
        video.paused ||
        video.readyState < 2
      )
        return false;
      if (getComputedStyle(video).opacity === '0') return false;
      const context = document.createElement('canvas').getContext('2d');
      context.drawImage(video, 0, 0, 1, 1);
      const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
      if (expected === 'black') return red < 10 && green < 10 && blue < 10;
      return expected === 'green' ? green > 130 && red < 50 : red > 150 && green < 60;
    },
    colour,
    // RTC can send smaller frames first while bandwidth estimation warms up.
    { timeout: 45_000 },
  );
}

async function createRoom(panel) {
  await panel.getByRole('link', { name: 'Nueva sesión' }).last().tap();
  const created = panel.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/v1/sessions',
  );
  await panel.getByRole('button', { name: 'Crear sesión' }).tap();
  const { session, joinUrl } = await (await created).json();
  assert.ok(isLocal(joinUrl));
  await panel.waitForURL('**/session/' + session.code, { timeout: 6_000 });
  return { session, joinUrl };
}

async function chooseSource(customer, invite, value) {
  if (customer.url() === 'about:blank') await customer.goto(new URL('/', invite.joinUrl).href);
  await customer.getByLabel('Código de sesión').fill(invite.session.code);
  await customer.getByRole('button', { name: 'Entrar', exact: true }).click();
  await customer.locator('#share-window').selectOption(value, { timeout: 5_000 });
  assert.equal(await customer.evaluate(() => window.testWindow.starts.length), 0);
  await customer.getByRole('button', { name: 'Compartir pantalla' }).click();
  await customer.waitForFunction(() => window.testWindow.peer?.connectionState === 'connected');
}

async function checkMonitor(panel, customer) {
  await chooseSource(customer, await createRoom(panel), 'display:27');
  const [start] = await customer.evaluate(() => window.testWindow.starts);
  assert.deepEqual(start, {
    command: 'begin_display_share',
    session: start.session,
    displayId: 27,
  });
  assert.ok(start.session);
  await customer.evaluate(() => window.testWindow.sendFrames());
  await expectVisibleFrame(panel, 'green');
  await panel
    .getByRole('button', { name: 'Capturar pantalla' })
    .and(panel.locator(':enabled'))
    .waitFor();
  const control = panel.getByRole('button', { name: 'Solicitar control' });
  assert.ok(
    await control.isEnabled(),
    'Monitor control should be available on the installed client.',
  );
  await control.tap();
  await customer.getByRole('button', { name: 'Rechazar' }).click();
  assert.equal(
    await customer.evaluate(() =>
      window.testWindow.actions.some((a) => a.command === 'grant_control'),
    ),
    false,
  );
  await control.tap();
  await customer.getByRole('button', { name: 'Permitir', exact: true }).click();
  await customer.getByRole('button', { name: 'Retirar control' }).waitFor();
  await panel.getByRole('button', { name: 'Pantalla completa', exact: true }).tap();
  const exitFullscreen = panel.getByRole('button', { name: /Salir de pantalla completa/i });
  await exitFullscreen.waitFor({ timeout: 5000 });
  await expectVisibleFrame(panel, 'green');
  await checkMobileControl(panel, customer);
  await exitFullscreen.tap();
  await customer.getByRole('button', { name: 'Retirar control' }).click();
  await control.and(panel.locator(':enabled')).waitFor();
  await panel.locator('video').tap();
  for (const [page, text, other] of [
    [panel, '¿Ves el escritorio?', customer],
    [customer, 'Sí, lo veo.', panel],
  ]) {
    const input = page.getByRole('textbox', { name: 'Mensaje', exact: true });
    if (!(await input.isVisible()))
      await page.getByRole('button', { name: /Chat de la sesión/ }).click();
    await input.fill(text);
    await page.getByRole('button', { name: 'Enviar', exact: true }).click();
    const log = other.getByRole('log');
    if (!(await log.isVisible()))
      await other.getByRole('button', { name: /Chat de la sesión/ }).click();
    await log.getByText(text, { exact: true }).waitFor();
    await page.getByRole('log').getByText('Entregado', { exact: true }).waitFor();
  }
  assert.equal(
    await customer.evaluate(
      () => window.testWindow.actions.filter((a) => a.event?.kind === 'click').length,
    ),
    1,
  );
  await customer.evaluate(() => {
    window.testWindow.privateWindow = true;
    window.testWindow.colour = '#d02020';
  });
  await expectVisibleFrame(panel, 'red');
  await panel.getByText('En vivo', { exact: true }).waitFor();
  await customer.getByRole('button', { name: 'Finalizar compartición' }).click();
  await customer.waitForFunction(
    (session) => window.testWindow.ends.includes(session),
    start.session,
  );
  await panel.getByRole('heading', { name: /Esperando al cliente/ }).waitFor();
  assert.equal(await panel.locator('video').evaluate((v) => v.srcObject), null);
  await customer.getByRole('link', { name: 'Volver al inicio' }).click();
  await customer.getByLabel('Código de sesión').waitFor();
  assert.equal(await customer.getByLabel('Código de sesión').inputValue(), '');
}

const mobile = await webkit.launch();
let desktop;
try {
  desktop = await chromium.launch({ executablePath: process.env.LUME_TEST_CHROME });
  const technician = await mobile.newContext(devices['iPhone 13']);
  const desktopContext = await desktop.newContext();
  for (const context of [technician, desktopContext]) {
    await context.route('**/*', (route) =>
      isLocal(route.request().url()) ? route.continue() : route.abort(),
    );
    await context.routeWebSocket('**/*', (socket) => {
      if (isLocal(socket.url())) socket.connectToServer();
      else socket.close();
    });
  }
  await technician.addInitScript(() => {
    Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined });
    Object.defineProperty(Element.prototype, 'webkitRequestFullscreen', { value: undefined });
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copiedInvite = text;
        },
      },
    });
  });
  await desktopContext.addInitScript(installCaptureFixture);
  const panel = await technician.newPage();
  const customer = await desktopContext.newPage();
  await openTestSignIn(panel);
  await checkMonitor(panel, customer);
  await panel.goto(new URL('/dashboard', panelUrl).href);
  const { session, joinUrl } = await createRoom(panel);
  assert.equal(await panel.getByRole('dialog').count(), 0);
  for (const [button, expected] of [
    ['Copiar código', session.code],
    ['Copiar enlace', joinUrl],
  ]) {
    await panel.getByRole('button', { name: button, exact: true }).tap();
    await panel.waitForFunction((value) => window.copiedInvite === value, expected);
  }
  await panel.getByRole('img', { name: 'Código QR de la invitación' }).waitFor();
  await panel.getByLabel('Visor de la sesión').getByText(session.code, { exact: true }).waitFor();
  await panel.getByText(joinUrl, { exact: true }).waitFor();
  await chooseSource(customer, { session, joinUrl }, 'window:19');
  await panel.getByRole('status').filter({ hasText: 'Esperando la primera imagen' }).waitFor();
  assert.equal(await panel.locator('video').evaluate((video) => video.videoWidth), 0);
  assert.equal(
    await panel.getByText('En vivo', { exact: true }).count(),
    0,
    'A connected peer without a frame is not live video.',
  );
  await customer.evaluate(() => window.testWindow.sendFrames());
  await expectVisibleFrame(panel, 'green');
  await panel.getByText('En vivo', { exact: true }).waitFor();

  await customer.evaluate(() => {
    window.testWindow.failOnce = true;
    window.testWindow.holdRecovery = true;
    window.testWindow.colour = '#d02020';
  });
  await panel
    .getByRole('status')
    .filter({ hasText: 'Recuperando la imagen' })
    .waitFor({ timeout: 5_000 });
  await customer.waitForFunction(() => Boolean(window.testWindow.resume));
  await customer.evaluate(() => {
    window.testWindow.holdRecovery = false;
    window.testWindow.resume();
  });
  await expectVisibleFrame(panel, 'red');
  assert.equal(await customer.evaluate(() => window.testWindow.failedReads), 1);
  await panel.getByText('En vivo', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Capturar pantalla' }).tap();
  await customer.getByRole('button', { name: 'Permitir', exact: true }).click();
  const saveImage = panel.getByRole('button', { name: 'Guardar imagen visible' });
  await saveImage.waitFor();
  await customer.evaluate(() => {
    window.testWindow.privateWindow = true;
  });
  await panel.getByRole('status').filter({ hasText: 'Imagen en pausa' }).waitFor();
  assert.ok(await saveImage.isDisabled(), 'A hidden desktop window cannot be saved.');
  await customer.evaluate(() => {
    window.testWindow.colour = '#000000';
    window.testWindow.privateWindow = false;
  });
  await expectVisibleFrame(panel, 'black');
  await panel.getByText('En vivo', { exact: true }).waitFor();
  const downloaded = panel.waitForEvent('download', { timeout: 6_000 });
  await saveImage.tap();
  const download = await downloaded;
  assert.match(download.suggestedFilename(), /\.png$/);
  const image = await readFile(await download.path());
  assert.deepEqual([...image.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(image.readUInt32BE(16), 640);
  assert.equal(image.readUInt32BE(20), 360);
  const pixel = await panel.evaluate(async (base64) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const context = document.createElement('canvas').getContext('2d');
    context.drawImage(image, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  }, image.toString('base64'));
  assert.ok(pixel.slice(0, 3).every((channel) => channel < 10) && pixel[3] === 255);

  assert.equal(await panel.getByText('¿Ves el escritorio?', { exact: true }).count(), 0);
  await panel.getByRole('button', { name: 'Finalizar sesión', exact: true }).tap();
  await customer.getByRole('link', { name: 'Volver al inicio' }).click();
  await customer.getByLabel('Código de sesión').waitFor();
  console.log(
    'PASS: monitor consent/refusal/revocation, mobile input and fullscreen, two-way chat and delivery, returning home from both ends, and a fresh session in the same window. WebKit also showed delayed video, recovery, privacy pause and the authorized PNG.',
  );
} finally {
  await desktop?.close();
  await mobile.close();
}
