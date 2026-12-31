// Tries the window it is in, with the same bridge as the page of the customer. What it has to do arrives as
// if it were the code of a session, and what happened is left in the folder of downloads.
import * as lume from '../../../client-web/src/lib/desktop-share';

/** Nothing else on the screen has it. */
const colour = [214, 0, 108];
const somebody = crypto.randomUUID();

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** What it was refused with, or that it was not. */
const refusal = (promise, limit = 5_000) =>
  Promise.race([
    Promise.resolve(promise).then(
      () => 'allowed',
      (error) => `${error.name}: ${error.message}`,
    ),
    wait(limit).then(() => 'no answer'),
  ]);
async function until(what, condition, limit = 10_000) {
  const end = performance.now() + limit;
  while (!(await condition())) {
    if (performance.now() > end) throw new Error(`Never happened: ${what}`);
    await wait(50);
  }
}

/** What it has done, and when it had the attention of the person. */
const steps = [];
const step = (name) => steps.push(`${new Date().toISOString().slice(11, 23)} ${name}`);
addEventListener('focus', () => step('comes to the front'));
addEventListener('blur', () => step('is no longer in front'));

const problems = [];
addEventListener('error', ({ message }) => problems.push(message));
addEventListener('unhandledrejection', ({ reason }) => problems.push(String(reason)));
addEventListener('securitypolicyviolation', ({ violatedDirective, blockedURI }) =>
  problems.push(`${violatedDirective} ${blockedURI}`),
);

/** What this window is, before asking anything of it. */
const facts = async () => ({
  address: location.href,
  size: [innerWidth, innerHeight],
  screen: { width: screen.width, bottom: (screen.availTop ?? 0) + screen.availHeight },
  secure: isSecureContext,
  languages: [...navigator.languages],
  agent: navigator.userAgent,
  device: await lume.deviceInfo(),
});

/** Sends the picture to somebody else, the way it goes to the technician. */
async function connect(stream, video) {
  const [here, there] = [new RTCPeerConnection(), new RTCPeerConnection()];
  here.onicecandidate = ({ candidate }) => candidate && there.addIceCandidate(candidate);
  there.onicecandidate = ({ candidate }) => candidate && here.addIceCandidate(candidate);
  there.ontrack = ({ track }) => {
    video.srcObject = new MediaStream([track]);
    video.play().catch(() => undefined);
  };
  const [track] = stream.getTracks();
  const sender = here.addTrack(track, stream);
  const propose = async (iceRestart) => {
    await here.setLocalDescription(await here.createOffer({ iceRestart }));
    await there.setRemoteDescription(here.localDescription);
    await there.setLocalDescription();
    await here.setRemoteDescription(there.localDescription);
  };
  await propose(false);
  // With what the page of the customer asks for: that it can be read.
  const parameters = sender.getParameters();
  parameters.degradationPreference = 'maintain-resolution';
  await sender.setParameters(parameters);
  return { again: () => propose(true), close: () => [here, there].forEach((peer) => peer.close()) };
}
async function through(stream, { width, height }) {
  const video = document.createElement('video');
  video.muted = true;
  const arrives = () => {
    const { videoWidth, videoHeight } = video;
    return videoWidth > 0 && Math.abs(videoWidth / videoHeight - width / height) < 0.05;
  };
  // A Mac asks first whether it can use the local network. As in a session, it tries again until it can.
  const { again, close } = await connect(stream, video);
  for (let left = 11; ; left -= 1) {
    try {
      await until('the picture on the other side', arrives, 8_000);
      return { video, close };
    } catch (error) {
      if (left === 0) throw error;
      step('tries again');
      await again();
    }
  }
}
/** How many colours there are, and how much of the picture is this window. */
function look(video) {
  const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(video, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const colours = new Set();
  let own = 0;
  for (let at = 0; at < data.length; at += 4) {
    const pixel = data.subarray(at, at + 3);
    colours.add((pixel[0] >> 4) * 256 + (pixel[1] >> 4) * 16 + (pixel[2] >> 4));
    // The way it travels changes the colours a little.
    own += colour.every((value, i) => Math.abs(value - pixel[i]) < 24) ? 1 : 0;
  }
  return {
    size: [canvas.width, canvas.height],
    colours: colours.size,
    own: (own * 4) / data.length,
  };
}

/** A Mac does not tell the page where its window is. */
const place = () => ({
  x: outerWidth ? screenX : undefined,
  y: outerWidth ? screenY : undefined,
  width: innerWidth,
  height: innerHeight,
});

/** The click of the person brings the window to the front, and here nobody presses. */
const inFront = () => until('the window is in front', () => document.hasFocus());

async function shareMonitor() {
  const [display] = await lume.shareDisplays();
  await inFront();
  const share = await lume.openNativeShare({ kind: 'display', id: display.id });
  await until('a picture', () => share.frameState === 'visible');
  step('is sharing');
  return { display, share };
}

async function check(found) {
  const { display, share } = await shareMonitor();
  found.displays = await lume.shareDisplays();
  found.windows = await lume.shareWindows();
  const { video, close } = await through(share.stream, display);
  step('has connected');
  const { width } = share.stream.getVideoTracks()[0].getSettings();
  await until('all the detail', () => video.videoWidth === width).catch(() => undefined);
  await wait(1_000);
  step('has been seen');
  found.received = look(video);

  const sizes = [place()];
  for (const compact of [true, false]) {
    await lume.setCompactWindow(compact);
    await wait(700);
    sizes.push(place());
  }
  step('has been small');
  found.sizes = sizes;
  const other = found.displays.find(({ id }) => id !== display.id);
  if (other) {
    await lume.setCompactWindow(true);
    await wait(700);
    found.aside = [place()];
    await inFront();
    await share.switchDisplay(other.id);
    await wait(700);
    found.aside.push(place());
    await share.switchDisplay(display.id);
    await lume.setCompactWindow(false);
    await wait(700);
  }

  // Whoever controls the computer from outside cannot touch this window.
  const heard = [];
  for (const kind of ['pointerdown', 'pointerup', 'click', 'contextmenu', 'wheel', 'keydown']) {
    addEventListener(kind, (event) => heard.push(kind) && event.preventDefault(), {
      passive: false,
    });
  }
  await inFront();
  await share.allowControl(somebody);
  step('can be controlled');
  // On Windows, that has put in front whatever else is open, until the person comes back.
  await leave({ code: 'ALLOWED', problems });
  await inFront();
  // Wherever it opens, it is so large that it is always in the middle of the screen.
  const [x, y] = [0.5, 0.5];
  found.control = [];
  for (const event of [
    { kind: 'move', x, y },
    { kind: 'click', x, y, button: 'left' },
    { kind: 'click', x, y, button: 'right' },
    { kind: 'down', x, y, button: 'left', modifiers: [] },
    { kind: 'up', x, y, button: 'left' },
    { kind: 'wheel', x, y, dx: 0, dy: 1, modifiers: [] },
    { kind: 'text', text: 'a' },
    { kind: 'press', key: 'Enter', modifiers: [] },
  ]) {
    found.control.push(await refusal(share.input(somebody, event)));
  }
  step('has been touched');
  await wait(500);
  found.heard = heard;
  await share.revokeControl();
  found.revoked = await refusal(share.input(somebody, { kind: 'text', text: 'a' }));

  // The longest text there can be, both ways.
  await inFront();
  await share.allowClipboard(somebody);
  const text = 'Muñón, 3 € «sí»\n'.repeat(4_000);
  await share.writeClipboard(somebody, text);
  const began = performance.now();
  found.copied = (await share.readClipboard(somebody)) === text;
  found.reading = Math.round(performance.now() - began);
  found.long = await refusal(share.writeClipboard(somebody, `${text}a`));
  await share.revokeClipboard();
  found.closed = await refusal(share.readClipboard(somebody));
  close();
  share.stop();

  const bytes = crypto.getRandomValues(new Uint8Array(60_000));
  const pieces = 5;
  const file = await lume.openNativeFile('Prueba: ñ.bin', bytes.length * pieces);
  for (let piece = 0; piece < pieces; piece += 1) {
    for (let at = 0; at < bytes.length; at += 16_384) {
      void file.write(bytes.subarray(at, at + 16_384));
    }
  }
  await file.finish();
  const whole = new Uint8Array(bytes.length * pieces);
  for (let piece = 0; piece < pieces; piece += 1) whole.set(bytes, piece * bytes.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', whole));
  found.file = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');

  found.problems = problems.splice(0);
  found.refused = await everythingElse();
  problems.length = 0;
}

/** What this page must not be able to do, whatever is written in it. */
async function everythingElse() {
  const { invoke } = window.lumeDesktop ?? window.__TAURI_INTERNALS__;
  const refused = {
    otherAddress: await refusal(lume.openExternal('https://example.com/')),
    otherCode: await refusal(lume.restartElevated('K7M2P --x')),
    otherCommand: await refusal(invoke('stop')),
    window: await refusal(invoke('plugin:window|close', { label: 'main' })),
    network: await refusal(fetch('https://example.com/')),
    place: await refusal(
      new Promise((done, fail) => navigator.geolocation.getCurrentPosition(done, fail)),
    ),
    camera: await refusal(navigator.mediaDevices.getUserMedia({ video: true })),
    microphone: await refusal(navigator.mediaDevices.getUserMedia({ audio: true })),
  };
  try {
    refused.code = new Function('return "allowed"')();
  } catch (error) {
    refused.code = error.name;
  }
  refused.otherWindow = window.open('https://example.com/') ? 'allowed' : 'nothing';
  // If it went, nobody would leave this report.
  location.assign('https://example.com/');
  await wait(1_000);
  return refused;
}

/** What it hands over to other programs: a page of Lume to the browser, and a file to the folders. */
async function handOver(found) {
  const before = new Set((await lume.shareWindows()).map(({ id }) => id));
  const file = await lume.openNativeFile('Abierto.txt', 0);
  await file.finish();
  await file.reveal();
  await lume.openExternal('https://lumeapp.es/ayuda');
  const opened = async () => (await lume.shareWindows()).filter(({ id }) => !before.has(id));
  const both = async () => (await opened()).length > 1;
  await until('two windows of other programs', both, 40_000).catch(() => undefined);
  // The one that opens first can still be without its title.
  await wait(3_000);
  found.opened = await opened();
}

/** Leaves everything on, for whoever wants to see how it ends. */
async function leaveOn() {
  const { share } = await shareMonitor();
  await inFront();
  await share.allowControl(somebody);
  await lume.setCompactWindow(true);
  return share;
}

/** What each code means. The rest only want to know what this window is. */
const tasks = {
  CHECK: check,
  HANDS: handOver,
  SHARE: leaveOn,
  /** And then the technician clicks on the desktop, which on a Mac sends every other window away. */
  async DESKS() {
    const share = await leaveOn();
    await share.input(somebody, { kind: 'click', x: 0, y: 1, button: 'left' });
    await wait(1_000);
  },
  async RUNAS() {
    await inFront();
    await lume.restartElevated('AFTER');
  },
};

async function run(code, how) {
  const found = { code, how, ...(await facts()), problems: [...problems] };
  try {
    await tasks[code]?.(found);
  } catch (error) {
    Object.assign(found, { failed: String(error), problems });
  }
  found.steps = steps.splice(0);
  await leave(found);
}
async function leave(found) {
  const report = new TextEncoder().encode(JSON.stringify(found));
  const file = await lume.openNativeFile(`lume-${found.code}.json`, report.length);
  await file.write(report);
  await file.finish();
}

document.body.style.background = `rgb(${colour})`;
lume.onOpenCode((code) => void run(code, 'link'));
void run(new URLSearchParams(location.search).get('code') ?? 'FACTS', 'start');
