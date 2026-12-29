/** The two people in a support session, each in a separate browser profile. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

export function launch(options = {}) {
  return chromium.launch({
    executablePath: process.env.LUME_TEST_CHROME || undefined,
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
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

export async function customer(browser, stack, { viewport, ...options } = {}) {
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: viewport ?? { width: 1280, height: 800 },
    locale: 'es-ES',
    ...options,
  });
  if (stack.relay) await forceRelay(context);
  await context.addInitScript(fakeScreen);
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
  if (clientName) await panel.getByLabel(/Nombre del cliente/).fill(clientName);
  const created = panel.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/v1/sessions',
  );
  await panel.getByRole('button', { name: 'Crear sesión' }).click();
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
