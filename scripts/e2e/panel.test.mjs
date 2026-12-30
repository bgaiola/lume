/**
 * The panel around the sessions: getting in and out, the history, the team,
 * and another program that opens a session for somebody.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';

import {
  customer,
  enterSharing,
  enterSharingDesktop,
  launch,
  openSession,
  phoneCode,
  pictureMoves,
  technician,
  until,
} from './actors.mjs';
import { startStack } from './stack.mjs';

let stack, browser;
before(
  async () => {
    [stack, browser] = await Promise.all([startStack(), launch()]);
  },
  { timeout: 120_000 },
);
after(async () => {
  await browser?.close();
  await stack?.stop();
});

const address = (name) => `${name}-${Math.random().toString(36).slice(2, 8)}@example.invalid`;

/** The API, as somebody or as another program. */
const as = (secret) => async (method, path, body) => {
  const response = await fetch(`${stack.urls.api}/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${secret}`,
      ...(body && { 'content-type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

/** A browser nobody has used before. */
async function visitor(options = {}) {
  const context = await browser.newContext({ locale: 'es-ES', acceptDownloads: true, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  return { context, page };
}

/** With their name, a company and the browser that shows it. */
async function holder(company) {
  const email = address('titular');
  const first = as((await stack.signIn(email)).accessToken);
  await first('PATCH', '/users/me', { name: 'Marta Ruiz' });
  assert.equal((await first('POST', '/organizations', { name: company })).status, 201);
  const session = await stack.signIn(email);
  return {
    email,
    api: as(session.accessToken),
    ...(await technician(browser, stack, { session })),
  };
}

/** Somebody else of the same company, in a browser of their own. */
async function colleagueOf(boss, name, role = 'TECHNICIAN') {
  const email = address('pedro');
  const invited = await boss.api('POST', '/organizations/me/invitations', { email, role });
  assert.equal(invited.status, 201);
  const { url } = await stack.mail(email, '/invitacion/');
  const api = as((await stack.signIn(email)).accessToken);
  await api('PATCH', '/users/me', { name });
  const accepted = await api('POST', `/invitations/${url.split('/').pop()}/accept`);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  return {
    email,
    api,
    ...(await technician(browser, stack, { session: await stack.signIn(email) })),
  };
}

/** Behind an open dialog nothing else can be found, so it has to be gone first. */
async function confirm(page, name) {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name }).click();
  await dialog.waitFor({ state: 'detached' });
}

test('signing in leads to the page they were going to, with the code or with the link', async () => {
  const email = address('luis');
  const { context, page } = await visitor();
  await page.goto(stack.urls.panel + '/equipo');
  await page.getByLabel('Tu correo').fill('esto no es un correo');
  await page.getByRole('button', { name: 'Enviar código' }).click();
  await page.getByText('Escribe una dirección de correo válida.').waitFor();
  await page.getByLabel('Tu correo').fill(email);
  await page.getByRole('button', { name: 'Enviar código' }).click();
  const code = page.getByLabel('Código de 6 cifras');
  await code.waitFor();
  const message = await stack.mail(email, 'callback?token=');

  // A wrong code says so, and the right one goes in without another press.
  await code.fill(message.code === '000000' ? '000001' : '000000');
  await page.getByText('Ese código no es válido o ha caducado', { exact: false }).waitFor();
  await code.fill(message.code);
  await page.waitForURL('**/equipo');
  await page.getByRole('button', { name: 'Crear empresa' }).waitFor();
  await context.close();

  const other = await visitor();
  await other.page.goto(stack.urls.panel + '/ajustes');
  await other.page.getByLabel('Tu correo').fill(email);
  const before = stack.logs.api.length;
  await other.page.getByRole('button', { name: 'Enviar código' }).click();
  const { url } = await stack.mail(email, 'callback?token=', before);
  const tab = await other.context.newPage();
  await tab.goto(url);
  await tab.getByRole('button', { name: 'Entrar en mi cuenta' }).click();
  await tab.waitForURL('**/ajustes');

  // The link has been used up.
  await tab.goto(url);
  await tab.getByRole('button', { name: 'Entrar en mi cuenta' }).click();
  await tab.getByText('Este enlace ya no sirve').waitFor();
  await other.context.close();
});

test('whoever comes back is still in, and whoever leaves is out', async () => {
  const email = address('rosa');
  const { context, page } = await visitor();
  await page.goto(stack.urls.panel + '/login');
  await page.getByLabel('Tu correo').fill(email);
  await page.getByRole('button', { name: 'Enviar código' }).click();
  const { code } = await stack.mail(email, 'callback?token=');
  await page.getByLabel('Código de 6 cifras').fill(code);
  await page.waitForURL('**/dashboard');

  // The short key is gone, as after a weekend: the browser gets another one by itself.
  await page.evaluate(() => localStorage.removeItem('lume-auth'));
  await page.goto(stack.urls.panel + '/ajustes');
  await page.getByText('Es el que estás usando').waitFor();
  await page.goto(stack.urls.panel + '/login');
  await page.waitForURL('**/dashboard');

  await page.getByRole('button', { name: 'Salir de tu cuenta' }).click();
  await page.getByLabel('Tu correo').waitFor();
  await page.goto(stack.urls.panel + '/dashboard');
  await page.getByLabel('Tu correo').waitFor();
  await context.close();
});

test('the first time, whoever attends says what to call them', async () => {
  const { page, context } = await technician(browser, stack);
  await page.goto(stack.urls.panel + '/session/new');
  await page.getByLabel(/A quién vas a atender/).fill('Ana Prieto');
  // Without it there is no session: the customer has to know who is going to help them.
  await page.getByRole('button', { name: 'Nueva sesión' }).click();
  const own = page.getByLabel('Tu nombre, como lo verán tus clientes');
  assert.ok(
    await own.evaluate((field) => field === document.activeElement && !field.validity.valid),
  );
  await own.fill('  Lucía Vidal ');
  await page.getByRole('button', { name: 'Nueva sesión' }).click();
  await page.waitForURL(/\/session\/[2-9A-Z]{5}$/);
  const client = await customer(browser, stack);
  await client.page.goto(`${stack.urls.client}/${page.url().split('/').pop()}`);
  await client.page.getByText('Te atiende Lucía Vidal.').waitFor();
  await client.context.close();

  await page.goto(stack.urls.panel + '/dashboard');
  await page.getByText('Ana Prieto').waitFor();
  assert.equal(await own.count(), 0);
  assert.deepEqual(page.problems, []);
  await context.close();
});

test('the history is searched, filtered, corrected and found again on the way back', async () => {
  const { page, api, context } = await holder('Talleres de Ejemplo');
  const { body: me } = await api('GET', '/auth/me');
  const row = (i, name, outcome, days) => `INSERT INTO "Session"
    ("id","code","status","hostUserId","organizationId","clientName","startedAt","endedAt","expiresAt","createdAt","updatedAt","outcome")
    SELECT 'c${me.id.slice(1, 15)}${String(i).padStart(8, '0')}', '${'ABCDEFGHJK'[i]}${me.id
      .slice(-9)
      .toUpperCase()
      .replace(/[^2-9A-HJ-NP-TU-Z]/g, 'Z')
      .slice(0, 4)}',
      'ENDED','${me.id}','${me.organizationId}','${name}', d, d + interval '10 minutes', d + interval '4 hours', d, now(), ${outcome ? `'${outcome}'` : 'NULL'}
    FROM (SELECT now() - interval '${days} days' AS d) AS t;`;
  await stack.sql(
    [
      row(0, 'Ana Prieto', 'RESOLVED', 1),
      row(1, 'Taller Soler', 'PENDING', 2),
      row(2, 'Jordi Puig', null, 60),
    ].join('\n'),
  );
  await page.goto(stack.urls.panel + '/dashboard');
  const list = page.getByRole('link', { name: /Ana Prieto|Taller Soler|Jordi Puig/ });
  await page.getByText('Jordi Puig').waitFor();
  assert.equal(await list.count(), 3);

  await page.getByLabel('Fecha').selectOption('30');
  await page.getByText('Jordi Puig').waitFor({ state: 'detached' });
  // Somebody stops to think after a space. The search that goes out meanwhile does not take it.
  const search = page.getByLabel('Buscar en el historial');
  await search.pressSequentially('taller ', { delay: 40 });
  await page.waitForURL('**/dashboard?*q=taller*');
  await search.pressSequentially('soler', { delay: 40 });
  assert.equal(await search.inputValue(), 'taller soler');
  await page.getByText('Ana Prieto').waitFor({ state: 'detached' });
  await page.waitForURL((url) => url.searchParams.get('q') === 'taller soler');
  await list.click();

  await page.getByRole('heading', { name: 'Taller Soler' }).waitFor();
  await page.getByLabel('Resuelto', { exact: true }).check();
  await page.getByLabel('Resumen').fill('Contraseña cambiada y comprobada.');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await page.getByText('Guardado.').waitFor();

  await page.getByRole('link', { name: 'Sesiones' }).last().click();
  await page.getByText('Contraseña cambiada y comprobada.').waitFor();
  assert.equal(await search.inputValue(), 'taller soler');
  assert.equal(await list.count(), 1);

  // Somebody from another company does not get to know that it exists.
  const stranger = await holder('Otra Empresa');
  await stranger.page.goto(`${stack.urls.panel}/sesiones/c${me.id.slice(1, 15)}00000000`);
  await stranger.page.getByText('Ya no existe').waitFor();
  await stranger.page.goto(stack.urls.panel + '/dashboard?q=Prieto');
  await stranger.page.getByText('Ninguna sesión coincide').waitFor();
  assert.deepEqual(page.problems, []);
  await Promise.all([context.close(), stranger.context.close()]);
});

test('a team grows and shrinks, and whoever is out is out at once', async () => {
  const boss = await holder('Cocinas de Ejemplo');
  const email = address('nueva');
  await boss.page.goto(stack.urls.panel + '/equipo');
  await boss.page.getByLabel('Correo de la persona').fill(email);
  await boss.page.getByRole('button', { name: 'Enviar invitación' }).click();
  await boss.page.getByText(`Invitación enviada a ${email}.`).waitFor();

  // From the message to the team, with the address already written.
  const guest = await visitor();
  await guest.page.goto((await stack.mail(email, '/invitacion/')).url);
  await guest.page.getByRole('heading', { name: 'Cocinas de Ejemplo' }).waitFor();
  await guest.page.getByRole('button', { name: `Entrar como ${email}` }).click();
  await guest.page.getByRole('button', { name: 'Enviar código' }).click();
  const { code } = await stack.mail(email, 'callback?token=');
  await guest.page.getByLabel('Código de 6 cifras').fill(code);
  await guest.page.getByRole('button', { name: 'Aceptar la invitación' }).click();
  await guest.page.waitForURL('**/dashboard');
  await guest.page.goto(stack.urls.panel + '/equipo');
  await guest.page.getByText('Compartes el historial').waitFor();

  // Made an administrator, they can manage the team too.
  await boss.page.reload();
  await boss.page.getByLabel(`Función de ${email}`).selectOption('ADMIN');
  await boss.page.waitForFunction(
    (name) => document.querySelector(`select[aria-label="Función de ${name}"]`)?.disabled === false,
    email,
  );
  assert.equal(await boss.page.getByLabel(`Función de ${email}`).inputValue(), 'ADMIN');
  const invite = guest.page.getByRole('button', { name: 'Enviar invitación' });
  await guest.page.reload();
  await invite.waitFor();
  // And not any more: their page finds out when it is told no.
  await boss.page.getByLabel(`Función de ${email}`).selectOption('TECHNICIAN');
  await guest.page.getByLabel('Correo de la persona').fill(address('otra'));
  await until('the change', async () => {
    const { body } = await boss.api('GET', '/organizations/me/members');
    return body.members.some((member) => member.email === email && member.role === 'TECHNICIAN');
  });
  await invite.click();
  await invite.waitFor({ state: 'detached' });

  const person = boss.page.getByRole('listitem').filter({ hasText: email });
  await person.getByRole('button', { name: 'Quitar' }).click();
  await confirm(boss.page, 'Quitar');
  assert.equal(await person.count(), 0);
  await guest.page.goto(stack.urls.panel + '/dashboard');
  await guest.page.getByLabel('Tu correo').waitFor();
  assert.deepEqual(boss.page.problems, []);
  await Promise.all([boss.context.close(), guest.context.close()]);
});

test('a session goes on with a colleague, and the customer knows who it is', async () => {
  const boss = await holder('Cocinas de Ejemplo');
  const colleague = await colleagueOf(boss, 'Pedro Gil');
  await colleague.page.goto(stack.urls.panel + '/dashboard');

  const { session } = await openSession(boss.page, stack, 'Ana Prieto');
  const client = await customer(browser, stack, { desktop: true });
  await enterSharingDesktop(client.page, stack, session.code);
  await pictureMoves(boss.page, 'with the first technician');
  await boss.page.getByRole('button', { name: 'Controlar' }).click();
  await client.page.getByText('¿Dejas que Marta Ruiz use el ratón').waitFor();
  await client.page.getByRole('button', { name: 'Permitir', exact: true }).click();
  await boss.page.getByText('Ya puedes controlar el equipo.').waitFor();

  await boss.page.getByRole('button', { name: 'Pasar a otra persona' }).click();
  await boss.page.getByRole('radio', { name: 'Pedro Gil' }).check();
  await boss.page.getByRole('button', { name: 'Pasar la sesión' }).click();
  await boss.page.getByText('Pedro Gil sigue con la sesión.').waitFor();
  await client.page.getByText('Marta Ruiz te pasa con otra persona').waitFor();
  assert.equal(await client.page.getByRole('list', { name: 'Lo que has permitido' }).count(), 0);

  // The next one finds it on the front page. Nothing that was allowed before counts for them.
  const row = colleague.page.getByRole('listitem').filter({ hasText: 'Ana Prieto' });
  await colleague.page.reload();
  await row.getByRole('link', { name: 'Abrir' }).click();
  await client.page.getByText('Conectado con Pedro Gil').waitFor();
  await pictureMoves(colleague.page, 'with the second technician');
  await colleague.page.getByRole('button', { name: 'Controlar' }).click();
  await client.page.getByText('¿Dejas que Pedro Gil use el ratón').waitFor();
  await client.page.getByRole('button', { name: 'No permitir' }).click();

  // They run nothing in the company, and can still give it back.
  await colleague.page.getByRole('button', { name: 'Pasar a otra persona' }).click();
  await colleague.page.getByRole('radio', { name: 'Marta Ruiz' }).waitFor();
  await colleague.page.getByRole('button', { name: 'Cancelar' }).click();

  // Whoever handed it over does not get back in.
  await boss.page.goto(`${stack.urls.panel}/session/${session.code}`);
  await boss.page.getByText('No tienes acceso a esta sesión').waitFor();

  await colleague.page.getByRole('button', { name: 'Finalizar' }).click();
  await colleague.page.getByRole('button', { name: 'Finalizar sesión' }).click();
  await client.page.getByText('La sesión ha terminado').waitFor();
  await boss.page.goto(`${stack.urls.panel}/sesiones/${session.id}`);
  await boss.page.getByText('Marta Ruiz pasa la sesión a Pedro Gil').waitFor();
  for (const { page } of [boss, colleague, client]) assert.deepEqual(page.problems, []);
  await Promise.all([boss, colleague, client].map(({ context }) => context.close()));
});

test('whoever leaves may know a key, and the panel says so until it is gone', async () => {
  const boss = await holder('Cocinas de Ejemplo');
  const colleague = await colleagueOf(boss, 'Pedro Gil', 'ADMIN');
  const body = { name: 'Programa de gestión' };
  const made = await colleague.api('POST', '/organizations/me/api-keys', body);
  assert.equal(made.status, 201);
  const warning = boss.page.getByText('Quien la creó ya no administra la empresa');

  await boss.page.goto(stack.urls.panel + '/ajustes');
  const key = boss.page.getByRole('listitem').filter({ hasText: body.name });
  await key.getByText('La creó Pedro Gil').waitFor();
  assert.equal(await warning.count(), 0);

  await boss.page.goto(stack.urls.panel + '/equipo');
  const person = boss.page.getByRole('listitem').filter({ hasText: colleague.email });
  await person.getByRole('button', { name: 'Quitar' }).click();
  const dialog = boss.page.getByRole('dialog');
  await dialog.getByText('seguirán funcionando: Programa de gestión').waitFor();
  await confirm(boss.page, 'Quitar');
  assert.equal(await person.count(), 0);

  await boss.page.goto(stack.urls.panel + '/ajustes');
  await warning.waitFor();
  assert.equal((await as(made.body.secret)('GET', '/connect/sessions')).status, 200);
  await key.getByRole('button', { name: 'Eliminar' }).click();
  await confirm(boss.page, 'Eliminar');
  assert.equal(await key.count(), 0);
  assert.equal((await as(made.body.secret)('GET', '/connect/sessions')).status, 401);
  assert.deepEqual(boss.page.problems, []);
  await Promise.all([boss.context.close(), colleague.context.close()]);
});

test('whoever turns on the second step needs their phone, or the codes they kept', async () => {
  const boss = await holder('Cocinas de Ejemplo');
  const colleague = await colleagueOf(boss, 'Pedro Gil');
  const { page } = colleague;
  await page.goto(stack.urls.panel + '/ajustes');
  await page.getByRole('button', { name: 'Activar' }).click();
  await page.getByRole('img', { name: 'Código QR para la aplicación' }).waitFor();
  const secret = (await page.locator('.steps-key').innerText()).replaceAll(' ', '');
  const six = page.getByLabel('Escribe las 6 cifras que enseña para Lume.');
  await six.fill(phoneCode(secret, 40));
  await page.getByText('Ese código no es válido. Espera a que cambie').waitFor();
  await six.fill(phoneCode(secret));
  await page.getByText('Guarda tus códigos de recuperación').waitFor();
  const kept = await page.locator('.recovery-codes li').allInnerTexts();
  assert.equal(kept.length, 10);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Descargar', exact: true }).click();
  const file = await readFile(await (await download).path(), 'utf8');
  for (const code of kept) assert.ok(file.includes(code));
  await page.getByRole('button', { name: 'Ya los he guardado' }).click();
  await page.getByText('Códigos de recuperación sin usar: 10.').waitFor();

  /** As far as the question that only their phone answers. */
  const askedFor = async (where) => {
    await where.goto(stack.urls.panel + '/equipo');
    await where.getByLabel('Tu correo').fill(colleague.email);
    const before = stack.logs.api.length;
    await where.getByRole('button', { name: 'Enviar código' }).click();
    const { code } = await stack.mail(colleague.email, 'callback?token=', before);
    await where.getByLabel('Código de 6 cifras').fill(code);
  };
  const other = await visitor();
  await askedFor(other.page);
  const fromPhone = other.page.getByLabel('Código de la aplicación');
  // The one that turned it on has been used, and the next one is already good.
  await fromPhone.fill(phoneCode(secret, 40));
  await other.page.getByText('Ese código no es válido. Espera a que cambie').waitFor();
  await fromPhone.fill(phoneCode(secret, 1));
  await other.page.waitForURL('**/equipo');
  await other.context.close();

  // From the link in the message, and without the phone.
  const lost = await visitor();
  await lost.page.goto(stack.urls.panel + '/login');
  await lost.page.getByLabel('Tu correo').fill(colleague.email);
  const before = stack.logs.api.length;
  await lost.page.getByRole('button', { name: 'Enviar código' }).click();
  await lost.page.goto((await stack.mail(colleague.email, 'callback?token=', before)).url);
  await lost.page.getByRole('button', { name: 'Entrar en mi cuenta' }).click();
  await lost.page.getByRole('button', { name: 'No tengo el teléfono' }).click();
  await lost.page.getByLabel('Código de recuperación').fill(kept[3].toLowerCase());
  await lost.page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await lost.page.waitForURL('**/dashboard');
  await lost.page.getByRole('link', { name: 'Ajustes' }).click();
  await lost.page.getByText('Códigos de recuperación sin usar: 9.').waitFor();

  // New ones, with one of the old, which stop working.
  await lost.page.getByRole('button', { name: 'Crear códigos nuevos' }).click();
  await lost.page.getByLabel('Código de la aplicación o de recuperación').fill(kept[4]);
  await confirm(lost.page, 'Crear');
  await lost.page.getByText('Guarda tus códigos de recuperación').waitFor();
  await lost.page.getByRole('button', { name: 'Desactivar' }).click();
  await lost.page.getByLabel('Código de la aplicación o de recuperación').fill(kept[5]);
  await lost.page.getByRole('dialog').getByRole('button', { name: 'Desactivar' }).click();
  await lost.page.getByText('Ese código no es válido. Espera a que cambie').waitFor();
  await lost.context.close();

  // Whoever runs the company opens the door again, and only that one.
  await boss.page.goto(stack.urls.panel + '/equipo');
  const person = boss.page.getByRole('listitem').filter({ hasText: colleague.email });
  await person.getByRole('button', { name: 'Ha perdido el teléfono' }).click();
  await confirm(boss.page, 'Desactivar');
  await person.getByText('Usa la verificación en dos pasos.').waitFor({ state: 'detached' });
  const again = await visitor();
  await askedFor(again.page);
  await again.page.waitForURL('**/equipo');
  await again.context.close();
  for (const each of [boss, colleague]) {
    assert.deepEqual(each.page.problems, []);
    await each.context.close();
  }
});

test('messages arrive in the language of the page', async () => {
  const { context, page } = await visitor({ locale: 'pt-BR' });
  const email = address('rafa');
  await page.goto(stack.urls.panel + '/login');
  await page.getByLabel('O seu e-mail').fill(email);
  await page.getByRole('button', { name: 'Enviar código' }).click();
  const { line } = await stack.mail(email, 'callback?token=');
  assert.match(line, /would have sent: Seu código e link de acesso ao Lume/);
  await context.close();
});

test('another program opens a session, and learns how it went', async () => {
  const { page, context } = await holder('Programa de Ejemplo');
  await page.goto(stack.urls.panel + '/ajustes');
  await page.getByLabel('Nombre del programa').fill('Gestión');
  await page.getByRole('button', { name: 'Crear clave' }).click();
  const secret = await page.locator('.secret code').innerText();
  const program = as(secret);
  const ticket = {
    technician: { email: address('soporte'), name: 'Luis Vega' },
    clientName: 'Ana Prieto',
    externalRef: 'INC-2041',
  };
  const { status, body } = await program('POST', '/connect/sessions', ticket);
  assert.equal(status, 201);

  // Whoever attends enters with the link alone. The permission leaves the address at once.
  const tech = await visitor({ viewport: { width: 1280, height: 800 } });
  await tech.page.goto(body.technicianUrl);
  await tech.page.getByText(body.session.code).first().waitFor();
  assert.equal(new URL(tech.page.url()).hash, '');
  const client = await customer(browser, stack);
  await enterSharing(client.page, body.session.customerUrl);
  await client.page.getByText('Luis Vega').first().waitFor();
  await pictureMoves(tech.page, 'opened by another program');
  await tech.page.getByRole('button', { name: 'Finalizar' }).click();
  await tech.page.getByRole('button', { name: 'Finalizar sesión' }).click();
  await tech.page.getByLabel('Resuelto', { exact: true }).check();
  await tech.page.getByLabel('Resumen para el historial').fill('Era el controlador de la llave.');
  await tech.page.getByRole('button', { name: 'Guardar', exact: true }).click();
  // There is no panel to go back to: only the program they came from.
  await tech.page.getByText('Guardado en el historial. Ya puedes cerrar esta pestaña.').waitFor();

  const after = await program('GET', `/connect/sessions/${body.session.id}`);
  assert.equal(after.body.session.status, 'ENDED');
  assert.equal(after.body.session.outcome, 'RESOLVED');
  assert.equal(after.body.session.summary, 'Era el controlador de la llave.');
  assert.equal(after.body.session.externalRef, 'INC-2041');

  // That link opens nothing else.
  await tech.page.goto(stack.urls.panel + '/dashboard');
  await tech.page.getByLabel('Tu correo').waitFor();

  // Without its key, the program is out.
  await page.getByRole('button', { name: 'Eliminar', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Eliminar' }).click();
  await page.getByText('Sin usar').waitFor({ state: 'detached' });
  await page.getByText('La creó').waitFor({ state: 'detached' });
  assert.equal((await program('GET', '/connect/sessions')).status, 401);
  assert.deepEqual(page.problems, []);
  await Promise.all([context.close(), tech.context.close(), client.context.close()]);
});

test('an open session can be entered again from the front page', async () => {
  const tech = await technician(browser, stack);
  const { session } = await openSession(tech.page, stack, 'Nuria, compras');
  await tech.page.goto(stack.urls.panel + '/dashboard');
  const row = tech.page.getByRole('listitem').filter({ hasText: 'Nuria, compras' });
  await row.getByText(session.code).waitFor();
  await row.getByRole('link', { name: 'Abrir' }).click();
  await tech.page.waitForURL('**/session/' + session.code);
  await tech.page.getByText(session.code).first().waitFor();

  // Once it ends somewhere else, the front page has it in the history.
  const client = await customer(browser, stack);
  await enterSharing(client.page, `${stack.urls.client}/${session.code}`);
  const front = await tech.context.newPage();
  await front.goto(stack.urls.panel + '/dashboard');
  await front.getByRole('link', { name: 'Abrir' }).waitFor();
  assert.equal(await front.getByRole('link', { name: /Nuria, compras/ }).count(), 0);
  await tech.page.getByRole('button', { name: 'Finalizar' }).click();
  await tech.page.getByRole('button', { name: 'Finalizar sesión' }).click();
  await tech.page.getByText('Sesión finalizada').waitFor();
  await front.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await front.getByRole('link', { name: /Nuria, compras/ }).waitFor();
  assert.equal(await front.getByRole('link', { name: 'Abrir' }).count(), 0);
  assert.deepEqual(tech.page.problems, []);
  await Promise.all([tech.context.close(), client.context.close()]);
});
