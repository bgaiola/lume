const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  desktopVersionsResponseSchema,
  macosArm64ReleaseVersion,
  windowsX64ReleaseVersion,
} = require('@lume/protocol');
const { NestFactory } = require('@nestjs/core');

const { DownloadsModule } = require('../dist/modules/downloads/downloads.module');

const gitHub = 'https://api.github.com/repos/bgaiola/lume/releases/latest';
const release = (...names) =>
  Response.json({
    assets: names.map((name) => ({
      name,
      browser_download_url: `https://example.invalid/${name}`,
    })),
  });

/** Asks for the versions three times, two of them at once, with GitHub answering as told. */
async function versions(t, answer) {
  let asked = 0;
  const request = global.fetch;
  t.mock.method(global, 'fetch', async (url) => {
    assert.equal(url, gitHub);
    asked += 1;
    return answer();
  });
  const app = await NestFactory.create(DownloadsModule, { logger: false });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const read = async () => {
    const response = await request(`${await app.getUrl()}/downloads/desktop/versions`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(desktopVersionsResponseSchema.parse(body), body);
    return body.versions;
  };
  const [first, second] = await Promise.all([read(), read()]);
  assert.deepEqual([second, await read()], [first, first]);
  assert.equal(asked, 1, 'GitHub is not asked every time, also when it fails');
  return first;
}

const published = {
  // The disk image was packed again without changing the application inside.
  'macos-arm64': macosArm64ReleaseVersion.replace(/-r\d+$/, ''),
  'windows-x64': windowsX64ReleaseVersion,
};

test('an installed application can ask which version is current', async (t) => {
  assert.match(published['macos-arm64'], /^\d+\.\d+\.\d+$/);
  assert.deepEqual(
    await versions(t, () => release('Lume_0.3.0_aarch64.dmg', 'Lume_0.4.1_amd64.deb')),
    { ...published, 'linux-x64': '0.4.1' },
  );
});

for (const [when, answer] of Object.entries({
  'its name does not say it': () => release('lume-linux-x86_64.AppImage'),
  'there is no Linux installer': () => release('Lume_0.3.0_aarch64.dmg'),
  'GitHub answers something else': () => Response.json({}),
  'GitHub refuses': () => new Response('rate limited', { status: 403 }),
  'GitHub is out of reach': () => Promise.reject(new Error('no network')),
})) {
  test(`the Linux version is left out when ${when}`, async (t) => {
    assert.deepEqual(await versions(t, answer), published);
  });
}
