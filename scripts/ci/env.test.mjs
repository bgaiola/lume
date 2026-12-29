// What `.env.example` offers is what the services read, and nothing they read is missing there.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseEnv } from 'node:util';

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
const names = (text, pattern) => [...text.matchAll(pattern)].map(([, name]) => name);

/** Read by a service, and on purpose not in the example. */
const elsewhere = {
  PORT: 'given by whoever hosts it',
  LUME_RELEASE: 'written in the image when it is built',
  RATE_LIMIT_FACTOR: 'only for tests',
  RESEND_BASE_URL: 'only for tests',
  SIGNALING_INTERNAL_URL: 'only in the containers of production',
  CLOUDFLARE_TURN_TTL_SECONDS: 'has a value that nobody needs to change',
};

test('the example has every setting that is read, and no other', async () => {
  const [example, compose, ...code] = await Promise.all(
    [
      '.env.example',
      'infrastructure/docker/docker-compose.yml',
      'apps/api/src/common/config/app.config.ts',
      'services/signaling/src/config.ts',
      'apps/web/src/lib/env.ts',
      'apps/client-web/src/lib/env.ts',
    ].map(read),
  );
  const offered = Object.keys(parseEnv(example)).sort();
  const readByCode = code.flatMap((text) => [
    ...names(text, /^ {2,4}([A-Z][A-Z0-9_]+): /gm),
    ...names(text, /readVar\(\s*'([A-Z_]+)'/g),
  ]);
  const used = new Set([...readByCode, ...names(compose, /\$\{([A-Z_]+)/g)]);
  assert.deepEqual(offered, [...used].filter((name) => !Object.hasOwn(elsewhere, name)).sort());
  assert.deepEqual(
    Object.keys(elsewhere).filter((name) => !used.has(name)),
    [],
    'nobody reads these any more',
  );
});

test('no secret of the example can start a service in production', async () => {
  const example = parseEnv(await read('.env.example'));
  for (const name of ['JWT_SECRET', 'MAGIC_LINK_SECRET', 'SIGNALING_WEBHOOK_SECRET']) {
    assert.match(example[name], /^replace_me_/, name);
  }
});
