const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { desktopVersionsResponseSchema, knownInstallers } = require('@lume/protocol');
const { NestFactory } = require('@nestjs/core');

const { DownloadsModule } = require('../dist/modules/downloads/downloads.module');

const gitHub = 'https://api.github.com/repos/bgaiola/lume/releases?per_page=100';
const at = 'https://github.com/bgaiola/lume/releases/download/';
const release = (tag, names, prerelease = false) => ({
  tag_name: tag,
  draft: false,
  prerelease,
  assets: names.map((name) => ({ name, browser_download_url: `${at}${tag}/${name}` })),
});

/** What there was on GitHub in December of 2026. */
const until2027 = [
  release('desktop-v0.4.0', [
    'Lume_0.4.0_aarch64.dmg',
    'Lume_0.4.0_amd64.deb',
    'Lume_0.4.0_x64_es-ES.msi',
    'SHA256SUMS',
  ]),
  release('windows-x64-v0.3.5', ['Lume_0.3.5_x64_es-ES.msi']),
  release('macos-arm64-v0.3.4-r2', ['Lume_0.3.4-r2_aarch64.dmg']),
  release('macos-arm64-v0.3.4', ['Lume_0.3.4_aarch64.dmg']),
  release('desktop-v0.3.0', [
    'Lume_0.3.0_aarch64.dmg',
    'Lume_0.3.0_amd64.deb',
    'Lume_0.3.0_x64-setup.exe',
    'Lume_0.3.0_x64_en-US.msi',
    'Lume_0.3.1_x64_es-ES.msi',
  ]),
  release('desktop-v0.1.0', ['Lume-0.1.0-1.x86_64.rpm', 'Lume_0.1.0_amd64.AppImage']),
];
const [windows, mac, linux] = knownInstallers.map((name) => at + name);
const today = {
  installers: { 'windows-x64': windows, 'macos-arm64': mac, 'linux-x64': linux },
  versions: { 'windows-x64': '0.4.0', 'macos-arm64': '0.4.0', 'linux-x64': '0.4.0' },
};

/** The API, with GitHub answering as told. */
async function start(t, answer) {
  const gitHubSays = { answer, asked: 0 };
  const request = global.fetch;
  t.mock.method(global, 'fetch', async (url) => {
    assert.equal(url, gitHub);
    gitHubSays.asked += 1;
    return gitHubSays.answer();
  });
  const app = await NestFactory.create(DownloadsModule, { logger: false });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const get = async (what) =>
    request(`${await app.getUrl()}/downloads/desktop/${what}`, { redirect: 'manual' });
  const address = async (platform) => {
    const response = await get(platform);
    assert.equal(response.status, 302);
    return response.headers.get('location');
  };
  return {
    gitHubSays,
    get,
    /** What everybody would receive, asked all at once. */
    async handsOut() {
      const [response, ...addresses] = await Promise.all([
        get('versions'),
        ...Object.keys(today.installers).map(address),
      ]);
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(desktopVersionsResponseSchema.parse(body), body);
      const platforms = Object.keys(today.installers);
      return {
        installers: Object.fromEntries(platforms.map((name, i) => [name, addresses[i]])),
        versions: body.versions,
      };
    },
  };
}

test('each person receives the newest installer that is published for their system', async (t) => {
  const api = await start(t, () => Response.json(until2027));
  assert.deepEqual(await api.handsOut(), today);
  assert.deepEqual(await api.handsOut(), today);
  assert.equal(api.gitHubSays.asked, 1, 'once for everybody, and not each time');
});

test('publishing what desktop-release builds is enough for everybody to receive it', async (t) => {
  const workflow = readFileSync(
    path.join(__dirname, '../../../.github/workflows/desktop-release.yml'),
    'utf8',
  );
  const [, list] = /^ *files=\((.+)\)$/m.exec(workflow);
  const names = [...list.matchAll(/"([^"]+)"/g)].map(([, name]) =>
    name.replace('${version}', '0.4.10'),
  );
  assert.equal(names.length, 3);
  const [msi, dmg, deb] = names.map((name) => `${at}desktop-v0.4.10/${name}`);
  const older = names.map((name) => name.replace('0.4.10', '0.4.9'));

  const api = await start(t, () =>
    Response.json([
      // In whatever order. Being tried, it is for nobody.
      release('desktop-v0.4.9', older),
      release('desktop-v0.4.10', [...names, ...names.map((n) => `${n}.cdx.json`), 'SHA256SUMS']),
      release('desktop-v0.5.0', ['Lume_0.5.0_x64_es-ES.msi'], true),
      ...until2027,
    ]),
  );
  assert.deepEqual(await api.handsOut(), {
    installers: { 'windows-x64': msi, 'macos-arm64': dmg, 'linux-x64': deb },
    versions: { 'windows-x64': '0.4.10', 'macos-arm64': '0.4.10', 'linux-x64': '0.4.10' },
  });
});

for (const [when, answer] of Object.entries({
  'refuses to answer': () => new Response('rate limited', { status: 403 }),
  'answers something else': () => Response.json({ message: 'Moved' }),
  'cannot be reached': () => Promise.reject(new Error('no network')),
})) {
  test(`when GitHub ${when}, people receive what they would have received before`, async (t) => {
    const api = await start(t, answer);
    assert.deepEqual(await api.handsOut(), today);
    assert.equal(api.gitHubSays.asked, 1);

    // It was working, and stops.
    const later = Date.now() + 11 * 60_000;
    t.mock.method(Date, 'now', () => later);
    const newer = 'Lume_0.4.1_amd64.deb';
    api.gitHubSays.answer = () => Response.json([release('desktop-v0.4.1', [newer]), ...until2027]);
    const { installers } = await api.handsOut();
    assert.equal(installers['linux-x64'], `${at}desktop-v0.4.1/${newer}`);
    Date.now.mock.mockImplementation(() => later + 11 * 60_000);
    api.gitHubSays.answer = answer;
    assert.deepEqual((await api.handsOut()).installers, installers);
    assert.equal(api.gitHubSays.asked, 3);
  });
}

test('a system without an installer says so', async (t) => {
  const api = await start(t, () => Response.json(until2027));
  const response = await api.get('macos-intel');
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, 'DOWNLOAD_NOT_AVAILABLE');
});
