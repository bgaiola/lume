/** The two people in a support session, each in a separate browser profile. */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { chromium, firefox, webkit } from 'playwright-core';

/** The engine of Chrome and Edge, that of Firefox, or that of Safari. */
export function launch(engine = process.env.LUME_E2E_ENGINE ?? 'chromium') {
  if (engine === 'webkit') return webkit.launch();
  if (engine === 'firefox') {
    return firefox.launch({
      firefoxUserPrefs: {
        'media.autoplay.blocking_policy': 0,
        'media.autoplay.default': 0,
        'media.navigator.permission.disabled': true,
        'media.navigator.streams.fake': true,
        // The relay of these tests is on this machine.
        'media.peerconnection.ice.loopback': true,
        // So is the other person, and their browser may not know the name that hides an address.
        'media.peerconnection.ice.obfuscate_host_addresses': false,
      },
    });
  }
  return chromium.launch({
    executablePath: process.env.LUME_TEST_CHROME || undefined,
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      // A page that says to be on the internet and has ours, which is on this machine, inside. And
      // the same as in Firefox with the addresses.
      '--disable-features=LocalNetworkAccessChecks,WebRtcHideLocalIpsWithMdns',
    ],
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
  if (!window.MediaDevices) return; // The empty page before the real one.
  // Not on the object of this page, which Safari's engine can throw away and make again.
  Object.defineProperty(MediaDevices.prototype, 'getDisplayMedia', {
    configurable: true,
    value: async () => {
      if (window.testDenyShare) throw new DOMException('denied', 'NotAllowedError');
      const [width, height] = window.testScreenSize ?? [960, 600];
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      // In memory: from any other, the real Safari hands over no pictures.
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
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
 * text field that shows what is typed from afar. What is `selected` there can
 * be copied. `testCalls` keeps everything it was told, and `testRefuse` makes
 * it answer the way each system can.
 */
export function fakeDesktop(platform) {
  const calls = (window.testCalls = []);
  const machine = (window.testMachine = {
    text: '',
    selected: '',
    clipboard: '',
    clicks: 0,
    pointer: [-1, -1],
    windows: [{ id: 11, title: 'Presupuesto cocina', app: 'Hoja de cálculo' }],
  });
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
    return Uint8Array.from(atob(canvas.toDataURL('image/jpeg', 0.8).split(',')[1]), (c) =>
      c.charCodeAt(0),
    );
  };
  const allowed = new Set();
  const answers = {
    device_info: () => ({
      platform,
      version: '0.4.0',
      elevated: false,
    }),
    share_displays: () => displays,
    share_windows: () => machine.windows,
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
      if (event.kind === 'press' && event.key === 'Backspace')
        machine.text = machine.text.slice(0, -1);
      if (event.kind === 'press' && event.modifiers.length > 0) {
        if (event.key === 'v') machine.text += machine.clipboard;
        // Programs take their time to copy.
        if (event.key === 'c' && machine.selected) {
          setTimeout(() => (machine.clipboard = machine.selected), 150);
        }
      }
    },
    clipboard_read: () => {
      if (!machine.clipboard) throw new Error('No text in clipboard');
      if (machine.clipboard.length > 64_000) throw new Error('Text too long');
      return machine.clipboard;
    },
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
    ignoreHTTPSErrors: stack.secure,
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
    ignoreHTTPSErrors: stack.secure,
    ...options,
  });
  if (stack.relay) await forceRelay(context);
  await (desktop
    ? context.addInitScript(fakeDesktop, desktop === true ? 'windows' : desktop)
    : context.addInitScript(fakeScreen));
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  watch(page, 'customer');
  return { context, page };
}

function watch(page, who) {
  page.problems = [];
  // A cut network logs failed requests. Those are the point of some tests. After that, what Safari's
  // engine says of whatever a reload leaves half way, and of a goodbye that nobody waited for.
  const expected =
    /net::ERR_|WebSocket|Failed to load resource|CORS request did not succeed|due to access control checks|Error sending string through RTCDataChannel/;
  const note = (text) => {
    if (!expected.test(text)) page.problems.push(`${who}: ${text}`);
  };
  page.on('pageerror', ({ message }) => note(message));
  page.on('console', (message) => {
    if (message.type() === 'error') note(message.text());
  });
}

/** Open a session from the panel, as a technician does. Returns the customer's link. */
export async function openSession(panel, stack, clientName) {
  await panel.goto(stack.urls.panel + '/session/new');
  const who = panel.getByLabel(/A quién vas a atender/);
  await who.waitFor();
  // Asked only the first time.
  const own = panel.getByLabel('Tu nombre, como lo verán tus clientes');
  if (await own.isVisible()) await own.fill('Lucía Vidal');
  if (clientName) await who.fill(clientName);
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

/** Lets a page use the clipboard without anybody in front. The other engines have no such permission. */
export const ownClipboard = (browser) =>
  browser.browserType().name() === 'chromium'
    ? { permissions: ['clipboard-read', 'clipboard-write'] }
    : {};

/**
 * The technician and the customer in one session, with its picture already in
 * front of the technician. `desktop` is the system of a customer who has the
 * application, and `elsewhere` their browser when it is another one.
 */
export async function meet(
  browser,
  stack,
  { desktop = false, name, elsewhere = browser, tech: techOptions, client: clientOptions } = {},
) {
  const [tech, client] = await Promise.all([
    technician(browser, stack, { ...ownClipboard(browser), ...techOptions }),
    customer(elsewhere, stack, { desktop, ...clientOptions }),
  ]);
  const { joinUrl, session } = await openSession(tech.page, stack, name);
  await (desktop
    ? enterSharingDesktop(client.page, stack, session.code)
    : enterSharing(client.page, joinUrl));
  await pictureMoves(tech.page, 'first connection');
  return {
    panel: tech.page,
    client: client.page,
    auth: tech.auth,
    code: session.code,
    joinUrl,
    api: (path, init = {}) =>
      fetch(`${stack.urls.api}/v1${path}`, {
        ...init,
        headers: { authorization: `Bearer ${tech.auth.accessToken}`, ...init.headers },
      }).then((r) => r.json()),
    /** What the application was told to do on the customer's computer. */
    actions: () =>
      client.page.evaluate(() =>
        window.testCalls
          .filter(({ command }) => command === 'manual_input')
          .map(({ event }) => event),
      ),
    async close() {
      const problems = [...tech.page.problems, ...client.page.problems];
      await Promise.all([tech.context.close(), client.context.close()]);
      assert.deepEqual(problems, []);
    },
  };
}

/** Where in the technician's window is a point of the customer's screen, both from 0 to 1. */
export async function placeOf(panel, x, y) {
  return panel.locator('video').evaluate(
    (video, [fx, fy]) => {
      const box = video.getBoundingClientRect();
      const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
      const [width, height] = [video.videoWidth * scale, video.videoHeight * scale];
      return [
        box.x + (box.width - width) / 2 + fx * width,
        box.y + (box.height - height) / 2 + fy * height,
      ];
    },
    [x, y],
  );
}

/** Fingers on a phone's screen, one or more at a time. */
export async function hand(page) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, points) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
  return {
    down: (...points) => touch('touchStart', points),
    move: (...points) => touch('touchMove', points),
    up: () => touch('touchEnd', []),
  };
}

/** Plays a recording, quickly and until its end, and tells what it is like. */
export async function watchVideo(page, bytes) {
  return page.evaluate(async (encoded) => {
    const data = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    // Safari's engine plays nothing without being told what it is.
    const type = atob(encoded.slice(0, 12)).slice(4, 8) === 'ftyp' ? 'video/mp4' : 'video/webm';
    const element = document.createElement('video');
    element.muted = true;
    element.src = URL.createObjectURL(new Blob([data], { type }));
    element.playbackRate = 2;
    await new Promise((resolve, reject) => {
      const broken = (what) => () => {
        const { readyState, currentTime, duration, error } = element;
        const seen = { bytes: data.length, readyState, currentTime, duration, why: error?.message };
        reject(new Error(`the video ${what}: ${JSON.stringify(seen)}`));
      };
      element.onended = resolve;
      element.onerror = broken('breaks');
      // A player that waits for ever would leave the whole test waiting with it.
      setTimeout(broken('does not end'), 30_000);
      element.play().catch(broken('does not play'));
    });
    return { width: element.videoWidth, height: element.videoHeight, length: element.duration };
  }, bytes.toString('base64'));
}

export async function until(what, condition, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const last = await condition();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${what} never happened`);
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

async function openChat(page) {
  const chat = page.getByRole('button', { name: /^Chat/ });
  const open = await chat.evaluate(({ ariaPressed, ariaExpanded }) => ariaPressed ?? ariaExpanded);
  if (open === 'false') await chat.click();
}
export async function write(page, text) {
  await openChat(page);
  await page.getByLabel('Mensaje', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Enviar mensaje' }).click();
}
/** One of the two writes, the other reads it. */
export async function say(from, to, text) {
  await openChat(to);
  await write(from, text);
  await to.getByRole('log').getByText(text, { exact: true }).waitFor();
}

/** How many pictures of the customer's screen the technician has been shown. */
export const pictureClock = (panel) =>
  panel.evaluate(() => {
    const video = document.querySelector('video');
    if (!video?.srcObject) return 0;
    // Firefox does not count those of a call, so they are counted here too, from the first time asked.
    if (video.testShown === undefined) {
      video.testShown = 0;
      const next = () =>
        video.requestVideoFrameCallback(() => {
          video.testShown += 1;
          next();
        });
      next();
    }
    return video.getVideoPlaybackQuality().totalVideoFrames || video.testShown;
  });

export async function pictureMoves(panel, label, timeout = 20_000) {
  const start = await pictureClock(panel);
  await until(
    `${label}: the technician's picture`,
    async () => (await pictureClock(panel)) > start + 5,
    timeout,
  );
}

/** What the application on their phone shows, now or in some half minutes. */
export function phoneCode(secret, ahead = 0) {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map((letter) => letters.indexOf(letter).toString(2).padStart(5, '0'));
  const key = Buffer.from(
    bits
      .join('')
      .match(/.{8}/g)
      .map((byte) => parseInt(byte, 2)),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + ahead));
  const mac = createHmac('sha1', key).update(counter).digest();
  const number = mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, '0');
}
