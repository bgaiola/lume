const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { NestFactory } = require('@nestjs/core');
const { DownloadsModule } = require('../dist/modules/downloads/downloads.module');

const english = 'Lume_0.3.0_x64_en-US.msi';
const spanish = 'Lume_0.3.0_x64_es-ES.msi';
const mac = 'Lume_0.3.0_aarch64.dmg';
const linux = 'Lume_0.3.0_amd64.deb';
const release = 'https://example.invalid/download/';
const publishedMac =
  'https://github.com/bgaiola/lume/releases/download/macos-arm64-v0.3.4-r2/Lume_0.3.4-r2_aarch64.dmg';
const publishedWindows =
  'https://github.com/bgaiola/lume/releases/download/windows-x64-v0.3.5/Lume_0.3.5_x64_es-ES.msi';
const gitHub = 'https://api.github.com/repos/bgaiola/lume/releases/latest';

for (const available of [
  [english, mac, linux, spanish],
  [english, linux],
]) {
  test(
    'Windows download stays on the qualified Spanish MSI when latest has ' +
      available.length +
      ' assets',
    async (t) => {
      const localDownloads = path.resolve(__dirname, '../public/downloads');
      const exists = fs.existsSync;
      t.mock.method(fs, 'existsSync', (file) =>
        typeof file === 'string' && path.dirname(file) === localDownloads ? false : exists(file),
      );
      const request = global.fetch;
      t.mock.method(global, 'fetch', async (url) => {
        assert.equal(url, gitHub);
        return Response.json({
          assets: available.map((name) => ({ name, browser_download_url: release + name })),
        });
      });
      const app = await NestFactory.create(DownloadsModule, { logger: false });
      try {
        await app.listen(0, '127.0.0.1');
        const origin = await app.getUrl();
        for (const [platform, expected] of Object.entries({
          'windows-x64': publishedWindows,
          'macos-arm64': publishedMac,
          'linux-x64': release + linux,
        })) {
          const response = await request(origin + '/downloads/desktop/' + platform, {
            redirect: 'manual',
          });
          assert.equal(response.status, 302);
          assert.equal(response.headers.get('location'), expected);
        }
      } finally {
        await app.close();
      }
    },
  );
}
