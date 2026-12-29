const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { windowsX64ReleaseVersion } = require('@lume/protocol');
const { NestFactory } = require('@nestjs/core');

const { DownloadsModule } = require('../dist/modules/downloads/downloads.module');
const { eventually } = require('./support/api.cjs');

const staged = path.resolve(__dirname, '../public/downloads');
const size = 32 * 1024 * 1024;

test('an installer staged here is served whole, and closed when the download is cancelled', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lume-api-downloads-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const installer = path.join(dir, 'installer');
  fs.writeFileSync(installer, Buffer.alloc(size, 'x'));

  // Instead of leaving a file in the place where the real ones go.
  const opened = [];
  const { existsSync, statSync, createReadStream } = fs;
  const real = (file) => (path.dirname(String(file)) === staged ? installer : file);
  t.mock.method(fs, 'existsSync', (file) => existsSync(real(file)));
  t.mock.method(fs, 'statSync', (file, options) => statSync(real(file), options));
  t.mock.method(fs, 'createReadStream', (file, options) => {
    opened.push(createReadStream(real(file), options));
    return opened.at(-1);
  });
  const app = await NestFactory.create(DownloadsModule, { logger: false });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const url = `${await app.getUrl()}/downloads/desktop/windows-x64`;

  const whole = await fetch(url);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-length'), String(size));
  assert.equal(
    whole.headers.get('content-disposition'),
    `attachment; filename="Lume_${windowsX64ReleaseVersion}_x64_es-ES.msi"`,
  );
  assert.equal((await whole.arrayBuffer()).byteLength, size);

  const cancelled = await fetch(url);
  await cancelled.body.cancel();
  await eventually(() => opened.length === 2 && opened.every(({ closed }) => closed));
});
