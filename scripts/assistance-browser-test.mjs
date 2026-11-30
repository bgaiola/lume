import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const log = process.env.LUME_TEST_MAIL_LOG;
if (!log)
  throw new Error('Set LUME_TEST_MAIL_LOG to the output of a disposable pnpm local instance.');
const browser = await chromium.launch({
  executablePath: process.env.LUME_TEST_CHROME,
  headless: true,
});
try {
  const tech = await browser.newContext({ acceptDownloads: true });
  const client = await browser.newContext();
  const panel = await tech.newPage();
  const customer = await client.newPage();
  for (const page of [panel, customer]) {
    page.setDefaultTimeout(15_000);
    await page.route('**/*', (route) =>
      ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
        ? route.continue()
        : route.abort(),
    );
  }
  await customer.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      value: async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 270;
        const ctx = canvas.getContext('2d');
        const draw = () => {
          ctx.fillStyle = '#164b45';
          ctx.fillRect(0, 0, 480, 270);
          ctx.fillStyle = 'white';
          ctx.fillText(String(performance.now()), 15, 25);
        };
        draw();
        setInterval(draw, 80);
        const stream = canvas.captureStream(12);
        window.testTrack = stream.getVideoTracks()[0];
        return stream;
      },
    });
  });
  const email = 'assistance-' + crypto.randomUUID() + '@example.invalid';
  await panel.goto('http://localhost:5173/login');
  await panel.locator('#email').fill(email);
  await panel.getByRole('button', { name: 'Enviar correo de acceso' }).click();
  let url;
  for (let i = 0; i < 50 && !url; i++) {
    const lines = (await readFile(log, 'utf8')).split('\n').filter((line) => line.includes(email));
    url = lines.join(' ').match(/http:\/\/localhost:5173\/auth\/callback\?token=[\w.-]+/)?.[0];
    if (!url) await wait(150);
  }
  assert.ok(url, 'local test mailbox');
  await panel.goto(url);
  await panel.getByRole('button', { name: 'Entrar en Lume' }).click();
  await panel.waitForURL('**/dashboard');
  const verification = await panel.request.post('http://localhost:3000/v1/auth/magic-link/callback', {
    data: {token: new URL(url).searchParams.get('token')},
  });
  assert.equal(verification.status(), 401, 'The used sign-in link must require a new email.');

  await panel.goto('http://localhost:5173/session/new');
  const created = panel.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/v1/sessions',
  );
  await panel.getByRole('button', { name: 'Crear sesión' }).click();
  const { joinUrl } = await (await created).json();
  assert.equal(new URL(joinUrl).origin, 'http://localhost:5174');
  await panel.getByRole('button', { name: 'Entrar a la sesión' }).click();
  await panel.getByText('Esperando al cliente...', { exact: true }).waitFor();
  await panel.getByText('Notas y resumen con IA', { exact: true }).click();
  const notes =
    'Pantalla sin señal. El cable de la pantalla estaba suelto. Conectamos el cable. La pantalla vuelve a funcionar.';
  await panel.getByLabel('Notas del técnico').fill(notes);
  const notesFile = panel.waitForEvent('download');
  await panel.getByRole('button', { name: 'Guardar notas' }).click();
  assert.equal(await readFile(await (await notesFile).path(), 'utf8'), notes);
  const extract = panel.getByRole('button', { name: 'Extraer frases clave' });
  if (await extract.isVisible()) {
    await extract.click();
    const draft = await panel.getByLabel('Borrador del resumen').inputValue();
    const lines = draft.split('\n');
    assert.equal(lines.length, 3);
    assert.ok(lines.every((line) => notes.includes(line.slice(2))));
    await panel.getByLabel('Borrador del resumen').fill('Incidencia resuelta.');
    const exported = panel.waitForEvent('download');
    await panel.getByRole('button', { name: 'Guardar resumen' }).click();
    assert.equal(await readFile(await (await exported).path(), 'utf8'), 'Incidencia resuelta.');
  }
  await panel.getByText('Notas y resumen con IA', { exact: true }).click();
  await customer.goto(joinUrl);
  await customer.getByRole('button', { name: 'Compartir pantalla' }).click();
  await panel.waitForFunction(() => document.querySelector('video')?.videoWidth === 480);
  const button = (name) => panel.getByRole('button', { name, exact: true });
  const choose = (name) => customer.getByRole('button', { name, exact: true }).click();
  const png = button('Capturar pantalla'),
    record = button('Grabar sesión');
  await png.waitFor();
  assert.equal(await button('Solicitar control').isDisabled(), true);
  const files = [];
  panel.on('download', (d) => files.push(d));
  await png.click();
  await choose('Rechazar');
  await panel.getByText('El cliente ha rechazado la solicitud.').waitFor();
  assert.equal(files.length, 0);
  await png.click();
  const picture = panel.waitForEvent('download');
  await choose('Permitir');
  const bytes = await readFile(await (await picture).path());
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
  assert.equal(bytes.readUInt32BE(16), 480);
  assert.equal(bytes.readUInt32BE(20), 270);
  await record.click();
  await choose('Rechazar');
  await record.click();
  await choose('Permitir');
  await customer.getByText('Grabación en curso.', { exact: false }).waitFor();
  await wait(1700);
  const video = panel.waitForEvent('download');
  await choose('Detener grabación');
  const movie = await video;
  assert.match(movie.suggestedFilename(), /\.(webm|mp4)$/);
  const movieBytes = await readFile(await movie.path());
  assert.ok(movieBytes.length > 500);
  const [metadata] = await Promise.all([
    panel.evaluate(
      async ({ bytes, mime }) => {
        const element = document.createElement('video');
        const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: mime }));
        try {
          return await new Promise((resolve, reject) => {
            element.onloadeddata = () => resolve([element.videoWidth, element.videoHeight]);
            element.onerror = () => reject(new Error('Downloaded movie is unreadable'));
            element.src = url;
          });
        } finally {
          URL.revokeObjectURL(url);
        }
      },
      {
        bytes: Array.from(movieBytes),
        mime: movie.suggestedFilename().endsWith('.mp4') ? 'video/mp4' : 'video/webm',
      },
    ),
  ]);
  assert.deepEqual(metadata, [480, 270]);
  await record.click();
  await choose('Permitir');
  await wait(1200);
  const finalVideo = panel.waitForEvent('download');
  await choose('Finalizar compartición');
  assert.ok((await readFile(await (await finalVideo).path())).length > 500);
  assert.equal(await customer.evaluate(() => window.testTrack.readyState), 'ended');
  assert.equal(files.length, 3);
  console.log(
    'PASS: login, unnamed session, two peers, permission refusal, 480x270 PNG and playable video, revocation and disconnect.',
  );
} finally {
  await browser.close();
}
