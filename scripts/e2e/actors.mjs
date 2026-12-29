/** The two people in a support session, each in a separate browser profile. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

export function launch(options = {}) {
  return chromium.launch({
    executablePath: process.env.LUME_TEST_CHROME || undefined,
    headless: true,
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      // A page that says to be on the internet and has ours, which is on this machine, inside.
      '--disable-features=LocalNetworkAccessChecks',
    ],
    ...options,
  });
}

/** Force media through the relay the test can cut, the way a closed network would. */
async function forceRelay(context) {
  await context.addInitScript(() => {
    const Native = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Native {
      constructor(config) {
        super({ ...config, iceTransportPolicy: 'relay' });
        (window.testPeers ??= []).push(this);
      }
    };
  });
}

/** A moving picture in place of the operating system's screen picker. */
export function fakeScreen() {
  if (!navigator.mediaDevices) return; // The empty page before the real one.
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    configurable: true,
    value: async () => {
      if (window.testDenyShare) throw new DOMException('denied', 'NotAllowedError');
      const [width, height] = window.testScreenSize ?? [960, 600];
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      window.testShares = (window.testShares ?? 0) + 1;
      const hue = window.testShares === 1 ? '#164b45' : '#5a2a68';
      const draw = () => {
        ctx.fillStyle = hue;
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = 'white';
        ctx.font = '28px sans-serif';
        ctx.fillText('Pantalla ' + window.testShares + ' ' + Math.round(performance.now()), 24, 48);
      };
      draw();
      setInterval(draw, 60);
      const stream = canvas.captureStream(15);
      window.testTrack = stream.getVideoTracks()[0];
      return stream;
    },
  });
}

/**
 * The native side of the application, imitated: two monitors, one window and a
 * text field that shows what is typed from afar. `testCalls` keeps everything
 * it was told, and `testRefuse` makes it answer the way each system can.
 */
export function fakeDesktop() {
  const calls = (window.testCalls = []);
  const machine = (window.testMachine = { text: '', clipboard: '', clicks: 0, pointer: [-1, -1] });
  const displays = [
    { id: 1, title: 'Monitor 1', width: 1920, height: 1080, primary: true },
    { id: 2, title: 'Monitor 2', width: 1280, height: 1024, primary: false },
  ];
  let display = displays[0];
  let sequence = 0;
  let generation = 1;
  const canvas = document.createElement('canvas');
  const picture = () => {
    canvas.width = display.width;
    canvas.height = display.height;
    const c = canvas.getContext('2d');
    c.fillStyle = display.id === 1 ? '#dfe6ee' : '#efe3d3';
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.fillStyle = '#fff';
    c.fillRect(120, 120, canvas.width - 240, 260);
    c.fillStyle = '#1b2430';
    c.font = '40px sans-serif';
    c.fillText(`${display.title} · Presupuesto`, 160, 190);
    c.font = '32px sans-serif';
    c.fillText(machine.text || 'Escribe aquí', 160, 270);
    c.fillText(`Clics: ${machine.clicks}`, 160, 330);
    // `toBlob` waits for an idle moment, which can take longer than any real capture.
    return Uint8Array.from(atob(canvas.toDataURL('image/jpeg', 0.8).split(',')[1]), (c) => c.charCodeAt(0));
  };
  const allowed = new Set();
  const answers = {
    device_info: () => ({ platform: window.testPlatform ?? 'windows', version: '0.4.0', elevated: false }),
    share_displays: () => displays,
    share_windows: () => [{ id: 11, title: 'Presupuesto cocina', app: 'Hoja de cálculo' }],
    begin_display_share: ({ displayId }) => {
      display = displays.find(({ id }) => id === displayId);
    },
    switch_display: ({ displayId }) => {
      display = displays.find(({ id }) => id === displayId);
      generation += 1;
    },
    async share_frame() {
      await new Promise((done) => setTimeout(done, 60));
      const jpeg = picture();
      const frame = new Uint8Array(17 + jpeg.length);
      const view = new DataView(frame.buffer);
      frame[0] = 1;
      view.setUint32(1, ++sequence, true);
      view.setFloat32(5, machine.pointer[0], true);
      view.setFloat32(9, machine.pointer[1], true);
      view.setUint32(13, generation, true);
      frame.set(jpeg, 17);
      return frame.buffer;
    },
    grant_control: ({ id }) => allowed.add(id),
    grant_clipboard: ({ id }) => allowed.add(id),
    manual_input({ id, event }) {
      if (!allowed.has(id)) throw new Error('Permission ended');
      if ('x' in event) machine.pointer = [event.x, event.y];
      if (event.kind === 'down') machine.clicks += 1;
      if (event.kind === 'text') machine.text += event.text;
      if (event.kind === 'press' && event.key === 'Backspace') machine.text = machine.text.slice(0, -1);
      if (event.kind === 'press' && event.key === 'v' && event.modifiers.length > 0) {
        machine.text += machine.clipboard;
      }
    },
    clipboard_read: () => machine.clipboard,
    clipboard_write: ({ text }) => {
      machine.clipboard = text;
    },
    file_begin: () => 1,
  };
  window.lumeDesktop = {
    async invoke(command, args = {}) {
      if (command !== 'share_frame') calls.push({ command, ...args });
      const refusal = window.testRefuse?.[command];
      if (refusal) throw new Error(refusal);
      return answers[command]?.(args);
    },
  };
}

export async function technician(browser, stack, { session, viewport, ...options } = {}) {
  const auth = session ?? (await stack.signIn());
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: viewport ?? { width: 1440, height: 900 },
    locale: 'es-ES',
    ...options,
  });
  if (stack.relay) await forceRelay(context);
  await context.addInitScript(
    ([origin, value]) => {
      if (location.origin === origin && !localStorage.getItem('lume-auth')) {
        localStorage.setItem('lume-auth', value);
      }
    },
    [stack.urls.panel, JSON.stringify({ state: auth, version: 0 })],
  );
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  watch(page, 'panel');
  return { context, page, auth };
}

export async function customer(browser, stack, { viewport, desktop = false, ...options } = {}) {
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: viewport ?? { width: 1280, height: 800 },
    locale: 'es-ES',
    ...options,
  });
  if (stack.relay) await forceRelay(context);
  await context.addInitScript(desktop ? fakeDesktop : fakeScreen);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  watch(page, 'customer');
  return { context, page };
}

function watch(page, who) {
  page.problems = [];
  page.on('pageerror', (error) => page.problems.push(`${who}: ${error.message}`));
  page.on('console', (message) => {
    // A cut network logs failed requests. Those are the point of some tests.
    if (message.type() === 'error' && !/net::ERR_|WebSocket|Failed to load resource/.test(message.text())) {
      page.problems.push(`${who}: ${message.text()}`);
    }
  });
}

/** Open a session from the panel, as a technician does. Returns the customer's link. */
export async function openSession(panel, stack, clientName) {
  await panel.goto(stack.urls.panel + '/session/new');
  if (clientName) await panel.getByLabel(/A quién vas a atender/).fill(clientName);
  const created = panel.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/v1/sessions',
  );
  await panel.getByRole('button', { name: 'Nueva sesión' }).click();
  const body = await (await created).json();
  assert.ok(body.joinUrl, 'the API answers with the link for the customer');
  await panel.waitForURL('**/session/' + body.session.code);
  return body;
}

/** The customer opens the link, says they know who is helping, and shows their screen. */
export async function enterSharing(client, joinUrl) {
  await client.goto(joinUrl);
  await client.getByLabel('He pedido yo esta ayuda').check();
  await client.getByRole('button', { name: 'Entrar y compartir pantalla' }).click();
  await client.getByText('Conectado con', { exact: false }).waitFor();
}

/** The same from the application, where a monitor is chosen in Lume itself. */
export async function enterSharingDesktop(client, stack, code) {
  await client.goto(`${stack.urls.client}/?code=${code}`);
  await client.getByLabel('He pedido yo esta ayuda').check();
  await client.getByRole('button', { name: 'Entrar y compartir' }).click();
  await client.getByText('Conectado con', { exact: false }).waitFor();
}

/** Our page inside another program's, the way FABBRO has it. */
export async function framedBy(site, page, stack, code) {
  await page.context().route(`${site}/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<body style="margin:0"><p>Otro programa</p><iframe
        style="width:60vw;height:40dvh;border:1px solid #999" referrerpolicy="no-referrer"
        allow="display-capture ${stack.urls.client}" src="${stack.urls.client}/${code}"></iframe>`,
    }),
  );
  await page.goto(`${site}/`);
  return page.frameLocator('iframe');
}

/** The customer says yes, once the question can be answered. */
export async function allow(client, question) {
  await client.getByRole('alert').getByText(question, { exact: false }).waitFor();
  await client.getByRole('button', { name: 'Permitir', exact: true }).click();
}

/** One of the two writes, the other reads it. */
export async function say(from, to, text) {
  for (const page of [from, to]) {
    const chat = page.getByRole('button', { name: /^Chat/ });
    if ((await chat.getAttribute('aria-pressed')) === 'false') await chat.click();
  }
  await from.getByLabel('Mensaje', { exact: true }).fill(text);
  await from.getByRole('button', { name: 'Enviar mensaje' }).click();
  await to.getByRole('log').getByText(text, { exact: true }).waitFor();
}

/** Seconds of new picture the technician has received since `mark`. */
export const pictureClock = (panel) =>
  panel.evaluate(() => {
    const video = document.querySelector('video');
    return video?.srcObject ? video.getVideoPlaybackQuality().totalVideoFrames : 0;
  });

export async function pictureMoves(panel, label, timeout = 20_000) {
  const start = await pictureClock(panel);
  await panel
    .waitForFunction(
      (from) => {
        const video = document.querySelector('video');
        return video?.srcObject && video.getVideoPlaybackQuality().totalVideoFrames > from + 5;
      },
      start,
      { timeout },
    )
    .catch(() => {
      throw new Error(`${label}: the technician's picture did not move`);
    });
}
