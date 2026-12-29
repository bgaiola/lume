import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

import { report, targets, whatIsDown } from './uptime.mjs';

/** Both sides: the services that are checked, and GitHub. */
let base;
let answers = {};
let asked = {};
let issues = [];
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, base);
  let body = '';
  for await (const piece of request) {
    body += piece;
  }
  if (!pathname.startsWith('/repos/')) {
    asked[pathname] = (asked[pathname] ?? 0) + 1;
    const answer = answers[pathname];
    const [status, text] = typeof answer === 'function' ? answer(asked[pathname]) : answer;
    response.writeHead(status).end(text);
    return;
  }
  assert.equal(request.headers.authorization, 'Bearer t');
  const sent = body && JSON.parse(body);
  const number = Number(/issues\/(\d+)/.exec(pathname)?.[1]);
  const issue = issues.find((candidate) => candidate.number === number);
  let result;
  if (request.method === 'GET') {
    result = issue ? issue.comments : issues.filter(({ state }) => state === 'open');
  } else if (pathname.endsWith('/comments')) {
    result = issue.comments.push({ body: sent.body });
  } else if (request.method === 'PATCH') {
    result = Object.assign(issue, sent);
  } else {
    result = issues.push({ number: issues.length + 1, state: 'open', comments: [], ...sent });
  }
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(result));
});
before(async () => {
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const env = () => ({
  GITHUB_API_URL: base,
  GITHUB_REPOSITORY: 'somebody/lume',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_RUN_ID: '7',
  GITHUB_TOKEN: 't',
});

test('tells what is down, and forgives an answer that comes at the second try', async () => {
  answers = {
    '/well': [200, 'ok'],
    '/slow': (time) => (time < 2 ? [502, ''] : [200, 'ok']),
    '/gone': [502, 'Bad gateway'],
    '/odd': [200, '<html>'],
  };
  asked = {};
  const list = Object.keys(answers).map((name) => ({ name, url: `${base}${name}` }));
  list[3].starts = '0{';
  assert.deepEqual(await whatIsDown(list, 1), [
    { name: '/gone', wrong: 'ha respondido 502' },
    { name: '/odd', wrong: 'ha respondido algo que no es' },
  ]);
  assert.deepEqual(asked, { '/well': 1, '/slow': 2, '/gone': 3, '/odd': 3 });
  const [nobody] = await whatIsDown([{ name: 'nobody', url: 'http://127.0.0.1:1/' }], 1);
  assert.equal(nobody.name, 'nobody');
});

test('opens one issue for the owner, adds only news, and closes it', async () => {
  issues = [];
  // Quotes of every kind: an answer is never read as code.
  const api = { name: 'API', wrong: 'ha respondido `502` ${process.exit()} "' };
  const panel = { name: 'Panel', wrong: 'ha respondido 404' };
  await report([api], env());
  await report([api], env());
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0].assignees, ['somebody']);
  assert.ok(issues[0].body.includes(api.wrong));
  assert.equal(issues[0].comments.length, 0);

  await report([api, panel], env());
  await report([api, panel], env());
  assert.equal(issues[0].comments.length, 1);

  await report([], env());
  assert.equal(issues[0].state, 'closed');
  await report([], env());
  assert.equal(issues.length, 1);

  await report([panel], env());
  assert.equal(issues.length, 2);
});

test('looks at everything people use', () => {
  const urls = targets.map(({ url }) => new URL(url).hostname);
  assert.deepEqual([...new Set(urls)].sort(), [
    'api.lumeapp.es',
    'app.lumeapp.es',
    'lumeapp.es',
    'signaling.lumeapp.es',
  ]);
});
