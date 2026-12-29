const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const {
  authenticatedUserSchema,
  invitationPreviewSchema,
  invitationSchema,
  invitationsResponseSchema,
} = require('@lume/protocol');

const { invitationToken, newEmail, panel, startApi } = require('./support/api.cjs');

const day = 24 * 60 * 60 * 1000;

let api;
before(async () => {
  api = await startApi();
});
after(() => api.stop());

const invite = (person, body, options = {}) =>
  api.post('/organizations/me/invitations', {
    token: person.token,
    body,
    status: 201,
    schema: invitationSchema,
    ...options,
  });
const pending = async (person) =>
  (
    await api.get('/organizations/me/invitations', {
      token: person.token,
      schema: invitationsResponseSchema,
    })
  ).invitations;
const tokenFor = (email) => invitationToken(api.mail.to(email).at(-1));
const preview = (token, options = {}) =>
  api.get(`/invitations/${token}`, { schema: invitationPreviewSchema, ...options });
const accept = (person, token, options = {}) =>
  api.post(`/invitations/${token}/accept`, {
    token: person.token,
    schema: authenticatedUserSchema,
    ...options,
  });

test('an invitation arrives by e-mail, says what it is, and lets the person in once', async () => {
  const owner = await api.company('Talleres Ruiz');
  await api.patch('/users/me', {
    token: owner.token,
    body: { name: 'Marta Ruiz' },
    schema: authenticatedUserSchema,
  });
  const email = newEmail('invitada');
  const invitation = await invite(owner, { email: email.toUpperCase(), role: 'ADMIN' });
  assert.deepEqual(
    [invitation.email, invitation.role, invitation.invitedBy],
    [email, 'ADMIN', 'Marta Ruiz'],
  );
  const lasts = new Date(invitation.expiresAt) - new Date(invitation.createdAt);
  assert.ok(Math.abs(lasts - 7 * day) < 5_000);
  const [message] = api.mail.to(email);
  assert.ok(message.html.includes(`href="${panel}/invitacion/`));

  const token = tokenFor(email);
  const stored = await api.prisma.invitation.findUnique({ where: { id: invitation.id } });
  assert.ok(!JSON.stringify(stored).includes(token), 'only its digest is stored');
  assert.deepEqual(await preview(token), {
    organizationName: 'Talleres Ruiz',
    invitedBy: 'Marta Ruiz',
    email,
    role: 'ADMIN',
  });

  const other = await api.signIn();
  await accept(other, token, { status: 403 });
  await api.post(`/invitations/${token}/accept`, { status: 401 });
  const guest = await api.signIn(email);
  const results = await Promise.all(
    [1, 2, 3].map(() =>
      api.send('POST', `/invitations/${token}/accept`, {
        token: guest.token,
        status: [200, 404, 409],
        schema: authenticatedUserSchema,
      }),
    ),
  );
  const accepted = results.filter(({ status }) => status === 200);
  assert.equal(accepted.length, 1, 'it works once, also when pressed three times');
  assert.deepEqual(
    [accepted[0].body.organizationId, accepted[0].body.role],
    [owner.organization.id, 'ADMIN'],
  );
  await preview(token, { status: 404 });
  assert.deepEqual(await pending(owner), []);
});

test('somebody who already has a company has to leave it first', async () => {
  const [mine, theirs] = [await api.company(), await api.company()];
  // The invitation goes out like any other: it does not tell that they use Lume elsewhere.
  await invite(mine, { email: theirs.email });
  const token = tokenFor(theirs.email);
  const refusal = await accept(theirs, token, { status: 409 });
  assert.match(refusal.message, /empresa/);
  await preview(token);
  await invite(mine, { email: mine.email }, { status: 409 });
});

test('inviting the same address again replaces the earlier invitation', async () => {
  const owner = await api.company();
  const email = newEmail();
  await invite(owner, { email });
  const first = tokenFor(email);
  const again = await invite(owner, { email, role: 'ADMIN' });
  await preview(first, { status: 404 });
  assert.equal((await preview(tokenFor(email))).role, 'ADMIN');
  assert.deepEqual(
    (await pending(owner)).map(({ id }) => id),
    [again.id],
  );
  await Promise.all([1, 2, 3].map(() => invite(owner, { email })));
  assert.equal((await pending(owner)).length, 1);
});

test('an invitation can be withdrawn, and expires on its own', async () => {
  const owner = await api.company();
  const [email, late] = [newEmail(), newEmail()];
  const { id } = await invite(owner, { email });
  const token = tokenFor(email);
  const stranger = await api.company();
  await api.delete(`/organizations/me/invitations/${id}`, { token: stranger.token, status: 404 });
  await preview(token);
  await api.delete(`/organizations/me/invitations/${id}`, { token: owner.token, status: 204 });
  await preview(token, { status: 404 });
  await api.delete(`/organizations/me/invitations/${id}`, { token: owner.token, status: 404 });

  const expiring = await invite(owner, { email: late });
  const lateToken = tokenFor(late);
  await api.prisma.invitation.update({
    where: { id: expiring.id },
    data: { expiresAt: new Date(Date.now() - 1_000) },
  });
  await preview(lateToken, { status: 404 });
  await accept(await api.signIn(late), lateToken, { status: 404 });
  assert.deepEqual(await pending(owner), []);
});

test('only owners and administrators invite, and never an owner', async () => {
  const owner = await api.company();
  const [admin, technician] = [await api.member(owner, 'ADMIN'), await api.member(owner)];
  await invite(admin, { email: newEmail(), role: 'ADMIN' });
  await invite(owner, { email: newEmail(), role: 'OWNER' }, { status: 400 });
  await invite(owner, { email: 'nobody' }, { status: 400 });
  for (const person of [technician, await api.signIn()]) {
    await invite(person, { email: newEmail() }, { status: 403 });
    await api.get('/organizations/me/invitations', { token: person.token, status: 403 });
    await api.delete('/organizations/me/invitations/any', { token: person.token, status: 403 });
  }
});

test('a company has at most fifty invitations waiting', async () => {
  const owner = await api.company();
  const expiresAt = new Date(Date.now() + day);
  const rows = Array.from({ length: 48 }, (_, i) => ({
    organizationId: owner.organization.id,
    email: `espera-${i}@example.invalid`,
    role: 'TECHNICIAN',
    digest: String(i).padStart(64, 'e'),
    expiresAt,
  }));
  await api.prisma.invitation.createMany({ data: rows });
  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      api.send('POST', '/organizations/me/invitations', {
        token: owner.token,
        body: { email: newEmail() },
        status: [201, 409],
        schema: invitationSchema,
      }),
    ),
  );
  assert.equal(results.filter(({ status }) => status === 201).length, 2);
  await invite(owner, { email: rows[0].email }); // Replacing one adds none.
  await api.prisma.invitation.updateMany({
    where: { email: rows[1].email },
    data: { expiresAt: new Date(0) },
  });
  await invite(owner, { email: newEmail() }); // Expired ones no longer wait.
});

test('an invitation whose message could not be sent does not stay behind', async () => {
  const owner = await api.company();
  api.mail.failing = true;
  await invite(owner, { email: newEmail() }, { status: 503 });
  api.mail.failing = false;
  assert.deepEqual(await pending(owner), []);
});

test('a made-up link says nothing', async () => {
  await preview('x'.repeat(43), { status: 404 });
  await preview('..%2F..%2Fusers%2Fme', { status: 404 });
  await accept(await api.signIn(), 'x'.repeat(43), { status: 404 });
});
