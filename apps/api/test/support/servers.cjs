const http = require('node:http');

async function listen(answer) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => answer({ req, res, body: raw ? JSON.parse(raw) : undefined }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  return `http://127.0.0.1:${server.address().port}`;
}

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

/** Stands where the mail provider is, so the message is read as it leaves the API. */
async function startMail() {
  const mail = { sent: [], failing: false };
  mail.url = await listen(({ res, body }) => {
    if (mail.failing) {
      const message = `mail to ${body.to} is down`;
      json(res, 500, { name: 'application_error', message, statusCode: 500 });
      return;
    }
    mail.sent.push(body);
    json(res, 200, { id: `mail-${mail.sent.length}` });
  });
  mail.to = (address) => mail.sent.filter(({ to }) => [to].flat().includes(address));
  return mail;
}

/** Stands where signaling is, and remembers what the API told it. */
async function startSignaling() {
  const signaling = { calls: [], health: 0, mode: 'up' };
  signaling.url = await listen(({ req, res, body }) => {
    const [, session, order] =
      /^\/internal\/sessions\/([a-z0-9]+)\/(end|hand-over)$/.exec(req.url) ?? [];
    if (session) {
      const secret = req.headers['x-lume-signaling-secret'];
      signaling.calls.push([order, { session, method: req.method, secret, ...body }]);
    } else if (req.url === '/health') {
      signaling.health += 1;
    }
    if (signaling.mode === 'silent') {
      return;
    }
    if (signaling.mode === 'broken') {
      json(res, 500, { status: 'broken' });
      return;
    }
    json(res, 200, { status: 'ok' });
  });
  const told = (what) => (session) =>
    signaling.calls
      .filter(([order, call]) => order === what && call.session === session)
      .map(([, call]) => call);
  signaling.ends = told('end');
  signaling.handovers = told('hand-over');
  return signaling;
}

module.exports = { startMail, startSignaling };
