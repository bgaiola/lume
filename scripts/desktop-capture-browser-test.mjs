import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { webkit } from 'playwright-core';
import ts from 'typescript';

// Exercise the bundled renderer in WebKit. Only the native window source is synthetic.
const source = await readFile(
  new URL('../apps/client-web/src/lib/desktop-share.ts', import.meta.url),
  'utf8',
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const server = createServer((req, res) => {
  if (req.url === '/desktop-share.js') {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(outputText);
  } else res.end('<body></body>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await webkit.launch();
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.evaluate(async () => {
    const image = document.createElement('canvas');
    image.width = 480;
    image.height = 270;
    image.getContext('2d').fillRect(0, 0, 480, 270);
    const jpeg = await (await new Promise((r) => image.toBlob(r, 'image/jpeg'))).arrayBuffer();
    let frame = 0;
    window.nativeEnds = 0;
    window.nativeStarts = [];
    window.mode = 'intermittent';
    window.lumeDesktop = {
      async invoke(name, args) {
        if (name === 'share_displays') return [{ id: 24, title: 'Prueba' }];
        if (name === 'begin_share' || name === 'begin_display_share')
          window.nativeStarts.push({ name, ...args });
        if (name === 'end_share') window.nativeEnds++;
        if (name !== 'share_frame') return;
        frame++;
        if (window.mode === 'intermittent' && frame === 2) throw new Error('Window capture failed');
        if (window.mode === 'missing') throw new Error('Window closed');
        if (window.mode === 'paused') return [];
        if (window.mode === 'stalled') return new Promise(() => {});
        window.frames = frame;
        return window.mode === 'fallback' ? Array.from(new Uint8Array(jpeg)) : jpeg;
      },
    };
    const { openNativeShare } = await import('/desktop-share.js');
    window.openTestShare = (source = { kind: 'window', id: 17 }) => openNativeShare(source);
    window.share = await window.openTestShare();
    window.track = window.share.stream.getVideoTracks()[0];
    window.ended = 0;
    window.track.addEventListener('ended', () => window.ended++);
  });
  await page.waitForFunction(() => window.frames >= 3 || window.ended);
  assert.equal(
    await page.evaluate(() => window.track.readyState),
    'live',
    'a lost frame ends the session',
  );
  assert.equal(
    await page.evaluate(() => window.share.frameState),
    'visible',
    'an actual black window remains visible',
  );
  await page.evaluate(() => {
    window.mode = 'paused';
  });
  await page.waitForFunction(() => window.share.frameState === 'paused');
  await page.evaluate(() => {
    window.mode = 'missing';
  });
  await page.waitForFunction(() => window.share.frameState === 'recovering');
  await page.evaluate(() => {
    window.mode = 'fallback';
  });
  await page.waitForFunction(() => window.share.frameState === 'visible');
  assert.equal(await page.evaluate(() => window.ended), 0);
  await page.evaluate(() => {
    window.mode = 'missing';
  });
  await page.waitForFunction(() => window.ended === 1, undefined, { timeout: 25000 });
  assert.equal(await page.evaluate(() => window.share.captureFailed), true);
  assert.equal(await page.evaluate(() => window.nativeEnds), 1);
  await page.evaluate(async () => {
    window.mode = 'ok';
    window.share = await window.openTestShare();
    window.track = window.share.stream.getVideoTracks()[0];
    window.mode = 'stalled';
  });
  await page.waitForFunction(() => window.share.frameState === 'visible');
  await page.waitForFunction(() => window.share.frameState === 'recovering');
  await page.evaluate(() => window.share.stop());
  assert.equal(
    await page.evaluate(() => window.track.readyState),
    'ended',
    'local stop is immediate during recovery',
  );
  assert.equal(await page.evaluate(() => window.share.captureFailed), false);
  const monitor = await page.evaluate(async () => {
    const before = window.nativeEnds;
    window.mode = 'ok';
    window.share = await window.openTestShare({ kind: 'display', id: 24 });
    const [track] = window.share.stream.getVideoTracks();
    const start = window.nativeStarts.at(-1);
    const result = { kind: window.share.kind, start, before, track: track.readyState };
    window.share.stop();
    return { ...result, stopped: track.readyState, ends: window.nativeEnds };
  });
  assert.equal(monitor.kind, 'display');
  assert.deepEqual(monitor.start, {
    name: 'begin_display_share',
    session: monitor.start.session,
    displayId: 24,
  });
  assert.ok(monitor.start.session);
  assert.equal(monitor.track, 'live');
  assert.equal(monitor.stopped, 'ended');
  assert.equal(monitor.ends, monitor.before + 1);
  console.log(
    'PASS: WebKit recovers a dropped frame, distinguishes a black window from a paused one, ends prolonged loss and stops on request.',
  );
} finally {
  await browser.close();
  server.close();
}
