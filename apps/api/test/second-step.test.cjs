const assert = require('node:assert/strict');
const { after, before, beforeEach, test } = require('node:test');
const {
  authSessionSchema,
  membersResponseSchema,
  recoveryCodesResponseSchema,
  secondStepNeededSchema,
  secondStepSetupResponseSchema,
  secondStepStateSchema,
} = require('@lume/protocol');

const { eventually, startApi, wait } = require('./support/api.cjs');

let api, codeAt;
before(async () => {
  api = await startApi();
  ({ codeAt } = require('../dist/common/crypto/one-time-codes'));
});
after(() => api.stop());
// A code that changes in the middle of a test would be another one.
beforeEach(async () => {
  const left = 30_000 - (Date.now() % 30_000);
  if (left < 3_000) {
    await wait(left + 50);
  }
});

const thisStep = () => Math.floor(Date.now() / 30_000);
const state = ({ token }) => api.get('/auth/second-step', { token, schema: secondStepStateSchema });

/** Somebody who has just turned it on, with their phone and their paper. */
const careful = async (person) => ({ ...person, ...(await api.turnOnSecondStep(person)) });

/** After the message, what is still to be done. */
async function ticketOf({ email }) {
  const { code } = await api.askToEnter(email);
  const { body, headers } = await api.send('POST', '/auth/email-code', {
    body: { email, code },
    schema: secondStepNeededSchema,
  });
  assert.equal(headers.get('set-cookie'), null, 'they are not in yet');
  return body.secondStep;
}
const enter = (ticket, code, status = 200) =>
  api.send('POST', '/auth/second-step/enter', {
    body: { ticket, code },
    status,
    schema: authSessionSchema,
  });

test('the codes are those of any application', () => {
  // RFC 6238, appendix B, for the key "12345678901234567890".
  const key = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for (const [seconds, code] of [
    [59, '287082'],
    [1_111_111_109, '081804'],
    [1_111_111_111, '050471'],
    [1_234_567_890, '005924'],
    [2_000_000_000, '279037'],
    [20_000_000_000, '353130'],
  ]) {
    assert.equal(codeAt(key, Math.floor(seconds / 30)), code);
  }
});

test('whoever turns it on needs the phone as well, by the code and by the link', async () => {
  const before = await api.signIn();
  assert.deepEqual(await state(before), { since: null, recoveryCodesLeft: 0 });
  const ana = await careful(before);
  assert.equal(
    ana.uri,
    `otpauth://totp/${encodeURIComponent(`Lume:${ana.email}`)}?secret=${ana.secret}&issuer=Lume`,
  );
  assert.equal((await state(ana)).recoveryCodesLeft, 10);

  const ticket = await ticketOf(ana);
  await enter(ticket, codeAt(ana.secret, thisStep() - 100), 401);
  const { body, headers } = await enter(ticket, await ana.phone());
  assert.equal(body.user.id, ana.user.id);
  assert.match(headers.get('set-cookie'), /^lume_session=/);

  const { token } = await api.askToEnter(ana.email);
  const { secondStep } = await api.post('/auth/magic-link/callback', {
    body: { token },
    schema: secondStepNeededSchema,
  });
  await enter(secondStep, await ana.phone());
});

test('a code works once, also for two who use it at the same time', async () => {
  const ana = await careful(await api.signIn());
  const ticket = await ticketOf(ana);
  const code = await ana.phone();
  const answers = await Promise.all([1, 2, 3].map(() => enter(ticket, code, [200, 401])));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 401, 401]);

  // The one that turned it on had been used too.
  const luis = await careful(await api.signIn());
  await enter(await ticketOf(luis), codeAt(luis.secret, thisStep() - 1), 401);
});

test('a phone whose clock is a little off is understood, and one from long ago is not', async () => {
  const ana = await careful(await api.signIn());
  const ticket = await ticketOf(ana);
  await ana.phone();
  await enter(ticket, codeAt(ana.secret, thisStep() - 3), 401);
  await enter(ticket, codeAt(ana.secret, thisStep() + 3), 401);
  await enter(ticket, codeAt(ana.secret, thisStep() - 1), 200);
  await enter(ticket, codeAt(ana.secret, thisStep() + 1), 200);
});

test('without the phone, each recovery code opens once', async () => {
  const ana = await careful(await api.signIn());
  const [first, second, third] = ana.recoveryCodes;
  assert.equal(new Set(ana.recoveryCodes).size, 10);
  assert.match(first, /^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);

  await enter(await ticketOf(ana), first);
  await enter(await ticketOf(ana), first, 401);
  // As people write what they read.
  await enter(await ticketOf(ana), ` ${second.toLowerCase().replace('-', ' ')} `);
  assert.equal((await state(ana)).recoveryCodesLeft, 8);
  await eventually(() =>
    api.mail.to(ana.email).some(({ text }) => /Códigos sin usar: 8\./.test(text)),
  );

  // Somebody else's do nothing.
  const luis = await careful(await api.signIn());
  await enter(await ticketOf(luis), third, 401);
});

test('after several wrong codes it has to wait, longer each time, and the paper still works', async () => {
  const ana = await careful(await api.signIn());
  const ticket = await ticketOf(ana);
  const wrong = async (times) => {
    for (let i = 0; i < times; i += 1) {
      await enter(ticket, codeAt(ana.secret, thisStep() - 100 - i), 401);
    }
  };
  const lock = async () => {
    const where = { userId: ana.user.id };
    const { lockedUntil } = await api.prisma.secondStep.findUnique({ where });
    return Math.round((lockedUntil - Date.now()) / 60_000);
  };
  const waited = () =>
    api.prisma.secondStep.update({
      where: { userId: ana.user.id },
      data: { lockedUntil: new Date(0) },
    });
  await wrong(5);
  assert.equal(await lock(), 15);
  await enter(ticket, await ana.phone(), 429);
  await enter(await ticketOf(ana), await ana.phone(), 429);

  await waited();
  await wrong(5);
  assert.equal(await lock(), 30);
  await api.prisma.secondStep.update({
    where: { userId: ana.user.id },
    data: { failures: 999, lockedUntil: new Date(0) },
  });
  await wrong(1);
  assert.equal(await lock(), 24 * 60, 'never more than a day');

  await enter(ticket, ana.recoveryCodes[0]);
  await enter(ticket, await ana.phone());
});

test('an open panel is not enough to turn it off or to get new codes', async () => {
  const ana = await careful(await api.signIn());
  const { token } = ana;
  const wrong = codeAt(ana.secret, thisStep() - 100);
  for (const path of ['off', 'recovery-codes']) {
    await api.post(`/auth/second-step/${path}`, { token, body: { code: wrong }, status: 409 });
    await api.post(`/auth/second-step/${path}`, { token, body: {}, status: 400 });
    await api.post(`/auth/second-step/${path}`, { body: { code: wrong }, status: 401 });
  }
  const { secret } = await api.post('/auth/second-step/setup', {
    token,
    schema: secondStepSetupResponseSchema,
  });
  const other = { secret, code: codeAt(secret, thisStep()) };
  await api.post('/auth/second-step', { token, body: other, status: 409 });

  const { recoveryCodes } = await api.post('/auth/second-step/recovery-codes', {
    token,
    body: { code: await ana.phone() },
    schema: recoveryCodesResponseSchema,
  });
  await enter(await ticketOf(ana), ana.recoveryCodes[0], 401);
  await enter(await ticketOf(ana), recoveryCodes[0]);

  await api.post('/auth/second-step/off', {
    token,
    body: { code: await ana.phone() },
    status: 204,
  });
  assert.deepEqual(await state(ana), { since: null, recoveryCodesLeft: 0 });
  await api.signIn(ana.email);
  await api.post('/auth/second-step/off', { token, body: { code: wrong }, status: 409 });
});

test('it is not on until a code proves that the phone has it', async () => {
  const ana = await api.signIn();
  const { token } = ana;
  const { secret } = await api.post('/auth/second-step/setup', {
    token,
    schema: secondStepSetupResponseSchema,
  });
  await api.post('/auth/second-step', {
    token,
    body: { secret, code: codeAt(secret, thisStep() - 100) },
    status: 409,
  });
  await api.post('/auth/second-step', {
    token,
    body: { secret: 'corta', code: '123456' },
    status: 400,
  });
  await api.signIn(ana.email);
});

test('a ticket is for its owner, for a while, and for nothing else', async () => {
  const ana = await careful(await api.signIn());
  const ticket = await ticketOf(ana);
  await api.get('/auth/me', { token: ticket, status: 401 });
  await enter(ana.token, await ana.phone(), 410);
  const old = await api.sign({ sub: ana.user.id, type: 'second-step' }, { expiresIn: '-1s' });
  await enter(old, await ana.phone(), 410);
  // Turned off from another place in the meantime: the message is enough again.
  await api.post('/auth/second-step/off', {
    token: ana.token,
    body: { code: await ana.phone() },
    status: 204,
  });
  await enter(ticket, codeAt(ana.secret, thisStep()), 410);

  // Another page cannot sign its visitors in with it.
  await api.post('/auth/second-step/enter', {
    body: { ticket, code: '123456' },
    headers: { origin: 'https://otra.example' },
    status: 403,
  });
});

test('whoever runs the company sees who has it, and helps whoever lost the phone', async () => {
  const owner = await api.company('Con dos pasos');
  const admin = await api.member(owner, 'ADMIN');
  const ana = await careful(await api.member(owner));
  const listed = async () => {
    const { members } = await api.get('/organizations/me/members', {
      token: owner.token,
      schema: membersResponseSchema,
    });
    return members.filter(({ secondStep }) => secondStep).map(({ id }) => id);
  };
  assert.deepEqual(await listed(), [ana.user.id]);

  const reset = (by, who, status = 204) =>
    api.post(`/organizations/me/members/${who.user.id}/second-step/off`, {
      token: by.token,
      body: {},
      status,
    });
  await reset(ana, admin, 403);
  await reset(await api.company('Otra'), ana, 404);
  assert.deepEqual(await listed(), [ana.user.id]);
  await reset(admin, ana);
  assert.deepEqual(await listed(), []);
  await eventually(() =>
    api.mail.to(ana.email).some(({ subject }) => /ha desactivado tu verificación/.test(subject)),
  );
  await api.signIn(ana.email);

  // Not their own, which would be a way around it, nor that of a holder.
  await careful(owner);
  await reset(owner, owner, 409);
  await reset(admin, owner, 403);
  assert.deepEqual(await listed(), [owner.user.id]);
});

test('nothing in the database opens an account', async () => {
  const ana = await careful(await api.signIn());
  const row = await api.prisma.secondStep.findUnique({ where: { userId: ana.user.id } });
  const written = JSON.stringify(row);
  for (const secret of [ana.secret, ...ana.recoveryCodes.map((code) => code.replace('-', ''))]) {
    assert.ok(!written.includes(secret));
  }
  // Nor does moving what is in one row to another.
  const luis = await careful(await api.signIn());
  await api.prisma.secondStep.update({
    where: { userId: luis.user.id },
    data: { secret: row.secret, recoveryCodes: row.recoveryCodes, usedStep: 0 },
  });
  await enter(await ticketOf(luis), ana.recoveryCodes[0], 401);
  await enter(await ticketOf(luis), codeAt(ana.secret, thisStep()), 500);

  // And it goes with the account.
  await api.delete('/users/me', { token: ana.token, status: 204 });
  assert.equal(await api.prisma.secondStep.count({ where: { userId: ana.user.id } }), 0);
});
