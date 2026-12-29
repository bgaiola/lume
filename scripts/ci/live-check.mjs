// Says whether what is published is what should be. After each release:
//
//   node scripts/ci/live-check.mjs            what is live now
//   node scripts/ci/live-check.mjs <commit>   and that it was made from there
//
// Reads only, and never signs in.
import { siteHeaders } from '../site/headers.mjs';

import { whatIsDown } from './uptime.mjs';

const commit = process.argv[2];
const api = 'https://api.lumeapp.es';
const signaling = 'https://signaling.lumeapp.es';
const sites = [
  { service: 'lume-panel', url: 'https://app.lumeapp.es', page: '/historial' },
  { service: 'lume-app', url: 'https://lumeapp.es', page: '/privacidad' },
];

const problems = [];
const expect = (what, actual, wanted) => {
  if (actual !== wanted) {
    problems.push(`${what}: ${actual ?? 'falta'}`);
  }
};
const get = (url, options) => fetch(url, { signal: AbortSignal.timeout(20_000), ...options });
/** One check that fails to answer does not hide the others. */
const check = (what, run) =>
  run().catch((error) => problems.push(`${what}: ${error.cause?.code ?? error.message}`));

const versions = {};
await Promise.all([
  ...sites.map(({ service, url, page }) =>
    check(url, async () => {
      const response = await get(url + page);
      expect(`${url}${page} responde`, response.status, 200);
      for (const [name, value] of Object.entries(siteHeaders(service))) {
        expect(`${url} cabecera ${name}`, response.headers.get(name), value);
      }
      versions[url] = /name="lume-release" content="([^"]*)"/.exec(await response.text())?.[1];
    }),
  ),
  ...[api, signaling].map((url) =>
    check(url, async () => {
      const response = await get(`${url}/health`);
      expect(`${url} responde`, response.status, 200);
      versions[url] = (await response.json()).release;
    }),
  ),
  check('Aviso de seguridad', async () => {
    const response = await get('https://lumeapp.es/.well-known/security.txt');
    const text = await response.text();
    expect('security.txt', response.headers.get('content-type')?.split(';')[0], 'text/plain');
    const until = Date.parse(/^Expires: (.+)$/m.exec(text)?.[1] ?? '');
    expect('security.txt al día', until > Date.now(), true);
  }),
  ...sites.map(({ url }) =>
    check('Permiso entre servicios', async () => {
      const asked = (origin) =>
        get(`${api}/v1/auth/me`, {
          method: 'OPTIONS',
          headers: { origin, 'access-control-request-method': 'GET' },
        }).then((response) => response.headers.get('access-control-allow-origin'));
      expect(`La API acepta ${url}`, await asked(url), url);
      expect('La API no acepta otra web', await asked('https://example.com'), null);
    }),
  ),
  check('Historial cerrado', async () => {
    const response = await get(`${api}/v1/sessions`);
    expect('El historial sin cuenta', response.status, 401);
  }),
  whatIsDown(undefined, 3_000).then((down) =>
    problems.push(...down.map(({ name, wrong }) => `${name}: ${wrong}`)),
  ),
]);

for (const [url, version] of Object.entries(versions)) {
  console.warn(`${url}  ${version ?? 'sin versión'}`);
  if (commit) {
    expect(`${url} versión`, version, commit);
  }
}
const list = [...new Set(problems)].sort();
console.warn(list.length > 0 ? `\nPor corregir:\n${list.join('\n')}` : '\nTodo en orden.');
process.exitCode = list.length > 0 ? 1 : 0;
