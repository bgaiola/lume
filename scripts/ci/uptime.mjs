// Checks that people can use Lume, and opens an issue when they cannot. GitHub
// writes to whoever the issue is assigned to. It runs there and not on our own
// machine, because our machine is one of the things that may be down.
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

/** @typedef {{ name: string, url: string, starts?: string }} Target */

/** @type {Target[]} */
export const targets = [
  { name: 'Página pública', url: 'https://lumeapp.es/' },
  { name: 'Panel', url: 'https://app.lumeapp.es/' },
  { name: 'API y base de datos', url: 'https://api.lumeapp.es/health' },
  { name: 'Servicio de conexión', url: 'https://signaling.lumeapp.es/health' },
  // What a browser asks for when it enters a session.
  {
    name: 'Entrada a las sesiones',
    url: 'https://signaling.lumeapp.es/socket.io/?EIO=4&transport=polling',
    starts: '0{',
  },
  ...['windows-x64', 'macos-arm64', 'linux-x64'].map((system) => ({
    name: `Descarga para ${system}`,
    url: `https://api.lumeapp.es/v1/downloads/desktop/${system}`,
  })),
];

/** What it answered, or nothing when all is well. @param {Target} target */
async function wrongWith({ url, starts }) {
  const asked = new AbortController();
  const late = setTimeout(() => asked.abort(new Error('sin respuesta')), 30_000);
  try {
    const response = await fetch(url, { signal: asked.signal });
    if (response.status !== 200) {
      return `ha respondido ${response.status}`;
    }
    if (starts && !(await response.text()).startsWith(starts)) {
      return 'ha respondido algo que no es';
    }
    return null;
  } catch (error) {
    return error.cause?.code ?? error.message;
  } finally {
    clearTimeout(late);
    // An installer is not read to the end.
    asked.abort();
  }
}

/** One slow answer is not an outage: three in a row are. */
export async function whatIsDown(list = targets, pauseMs = 15_000) {
  const results = await Promise.all(
    list.map(async (target) => {
      for (let attempt = 1; ; attempt++) {
        const wrong = await wrongWith(target);
        if (!wrong || attempt === 3) {
          return wrong && { name: target.name, wrong };
        }
        await wait(pauseMs);
      }
    }),
  );
  return results.filter((result) => result !== null);
}

/** @param {{ name: string, wrong: string }[]} down */
export async function report(down, env = process.env) {
  const repository = `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}`;
  const github = async (method, path, body) => {
    const response = await fetch(`${repository}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${env.GITHUB_TOKEN}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
      },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`GitHub: ${method} ${path} ${response.status} ${await response.text()}`);
    }
    return response.json();
  };
  const [open] = await github('GET', '/issues?state=open&labels=uptime&per_page=1');

  if (down.length === 0) {
    if (open) {
      await github('POST', `/issues/${open.number}/comments`, { body: 'Todo vuelve a responder.' });
      await github('PATCH', `/issues/${open.number}`, { state: 'closed' });
    }
    return;
  }
  // The mark says what is down, so the same news is not told every 15 minutes.
  const mark = `<!-- ${down.map(({ name }) => name).join(', ')} -->`;
  const body = [
    ...down.map(({ name, wrong }) => `- **${name}**: ${wrong}`),
    '',
    `[Ver la comprobación](${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID})`,
    mark,
  ].join('\n');
  if (!open) {
    await github('POST', '/issues', {
      title: 'Lume no funciona',
      body,
      labels: ['uptime'],
      assignees: [env.GITHUB_REPOSITORY.split('/')[0]],
    });
    return;
  }
  const comments = await github('GET', `/issues/${open.number}/comments?per_page=100`);
  if (!(comments.at(-1)?.body ?? open.body ?? '').includes(mark)) {
    await github('POST', `/issues/${open.number}/comments`, { body });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const down = await whatIsDown();
  for (const { name, wrong } of down) {
    console.error(`${name}: ${wrong}`);
  }
  // Seen before it is told: if telling fails, the list is already in the log.
  await report(down);
  process.exitCode = down.length > 0 ? 1 : 0;
}
