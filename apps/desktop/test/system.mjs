// The three systems do the same things in their own way: how each one opens the application and its links, and
// how somebody who is in front of the computer closes it, presses on it and writes.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env, platform } from 'node:process';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const run = promisify(execFile);
export const beside = (file) => fileURLToPath(new URL(file, import.meta.url));
const ofScript = (file, ...options) => [
  ...['-ExecutionPolicy', 'Bypass', '-File', beside(file)],
  ...options.map(String),
];
const script = (...what) => run('powershell', ofScript(...what));

/** The application that is installed. */
export const program = env.LUME_APPLICATION;
/** Where to leave what the application said and what the screen showed. */
export const pictures = env.LUME_TEST_PICTURES;
if (pictures) mkdirSync(pictures, { recursive: true });
/** On Linux, the programs that open files and pages. */
const others = join(tmpdir(), 'lume-programs');

export const system = {
  win32: {
    name: 'windows',
    language: async () => (await run('powershell', ['(Get-UICulture).Name'])).stdout.trim(),
    visit: (link) => run('powershell', ['Start-Process', link]),
    // With a link, Windows opens it by its short name: LUME-D~1.EXE.
    find: () => run('powershell', ["(Get-Process | Where-Object Name -Match '^lume-d').Id"]),
    /** On its title or, with a place, on that point of its page. */
    press: ({ pid }, ...place) => script('press.ps1', pid, ...place),
    type: (text) => script('type.ps1', text),
    agree: ({ pid }) => script('agree.ps1', pid),
    takeAway: () => script('without-webview2.ps1'),
    /** What Windows asks before a program changes the computer. Whoever listens to it waits for the answer. */
    ask: () => once(spawn('powershell', ofScript('question.ps1'), { stdio: 'ignore' }), 'exit'),
    refuse: () => script('question.ps1', '-No'),
    /** Whether the screen is asked to stay on although nobody touches the computer. */
    staysOn: async () =>
      /^DISPLAY:[^:]*lume-desktop/m.test((await run('powercfg', ['/requests'])).stdout),
    close: ({ pid }) => run('taskkill', ['/PID', pid]),
    photograph: (file) => script('photograph.ps1', file),
    stopPage: () =>
      run('powershell', [
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" |
          Where-Object CommandLine -Match 'type=renderer.*app\\.lume\\.desktop|app\\.lume\\.desktop.*type=renderer' |
          ForEach-Object { Stop-Process -Force -Id $_.ProcessId }`,
      ]),
    origin: (file) => readFileSync(`${file}:Zone.Identifier`, 'utf8'),
    opened: [/Downloads/, /Edge/],
    /** Another monitor, which does not exist. See monitor.ps1. */
    async plug() {
      const cable = spawn(env.LUME_TEST_MONITOR, { stdio: ['pipe', 'pipe', 'inherit'] });
      const [said] = await once(createInterface({ input: cable.stdout }), 'line');
      const [ready, , , width, height] = said.split(' ');
      if (ready !== 'ready') throw new Error(said);
      return { proportion: width / height, unplug: () => cable.stdin.end() };
    },
  },
  darwin: {
    name: 'macos',
    options: (language) => ['-AppleLanguages', `(${language})`],
    language: () => 'pt-BR',
    async visit(link) {
      // For a moment it can take the one that has just been closed for one that is open.
      for (let left = 20; ; left -= 1) {
        try {
          return await run('open', [link]);
        } catch (error) {
          if (left === 0) throw error;
          await wait(500);
        }
      }
    },
    find: () => run('pgrep', ['-x', 'lume-desktop']),
    place: ({ pid }) => run('swift', [beside('place.swift'), pid]),
    staysOn: async ({ pid }) =>
      new RegExp(`pid ${pid}\\(.*DisplaySleep`).test(
        (await run('pmset', ['-g', 'assertions'])).stdout,
      ),
    close: ({ pid }) => run('swift', [beside('close.swift'), pid]),
    photograph: (file) => run('screencapture', ['-x', file]),
    stopPage: () => run('pkill', ['-KILL', '-f', 'com.apple.WebKit.WebContent']),
    origin: async (file) => (await run('xattr', ['-p', 'com.apple.quarantine', file])).stdout,
    opened: [/^Downloads .*Finder/, /Safari/],
  },
  linux: {
    name: 'linux',
    env: (language) => ({
      LANGUAGE: '',
      LC_ALL: '',
      LANG: `${language.replace('-', '_')}.UTF-8`,
      XDG_DATA_HOME: others,
      BROWSER: join(others, 'opens'),
    }),
    language: () => 'pt-BR',
    // It does not end until the application does.
    visit: async (link) => spawn('xdg-open', [link], { detached: true, stdio: 'ignore' }).unref(),
    find: () => run('pgrep', ['-o', '-f', `^${program}`]),
    /** On that point of the screen. */
    press: (_, ...place) =>
      run('xdotool', ['mousemove', ...place.map(String), 'sleep', '0.1', 'click', '1']),
    type: (text) => run('xdotool', ['type', '--delay', '20', text]),
    async staysOn() {
      // The server does not say who has asked for it, only whether the screen is off.
      await run('xset', ['s', '2', '0']);
      await wait(5_000);
      const { stdout } = await run('xssstate', ['-s']);
      await run('xset', ['s', 'off']);
      return stdout.trim() === 'off';
    },
    close: () => run('wmctrl', ['-x', '-c', 'lume.lume']),
    photograph: (file) => run('import', ['-window', 'root', file]),
    stopPage: () => run('pkill', ['-KILL', '-f', `^${program} --type=renderer`]),
    opened: [/^.*\/Downloads /, /^https:\/\/lumeapp\.es\/ayuda /],
  },
}[platform];

if (platform === 'linux') {
  // One that shows in its title what it was asked to open, whatever this computer has.
  const opens = join(others, 'opens');
  const list = join(others, 'applications');
  mkdirSync(list, { recursive: true });
  const title = '$(realpath -e "$1" || echo "$1")';
  writeFileSync(opens, `#!/bin/sh\nexec xterm -T "${title}" -e cat\n`, { mode: 0o755 });
  writeFileSync(
    join(list, 'opens.desktop'),
    `[Desktop Entry]\nType=Application\nName=Opens\nExec=${opens} %u\n`,
  );
  writeFileSync(
    join(list, 'mimeapps.list'),
    '[Default Applications]\ninode/directory=opens.desktop\nx-scheme-handler/https=opens.desktop\n',
  );
}

/** Opens the application for somebody who speaks this language. Windows only has the one of the computer. */
export function open(options = [], { language = 'pt-BR', more = {} } = {}) {
  // Not with ours: whatever it opens would have it too, and this would never finish.
  const said = pictures ? openSync(join(pictures, 'output.txt'), 'a') : 'ignore';
  const child = spawn(program, [...(system.options?.(language) ?? []), ...options], {
    stdio: ['ignore', said, said],
    env: { ...env, ...system.env?.(language), ...more },
  });
  const ended = once(child, 'exit').then(([code]) => code);
  return { pid: String(child.pid), ended, stop: () => child.kill('SIGKILL') };
}
/** Opens a link while the application is open, which is the one that has to receive it. */
export async function follow(link) {
  if (platform !== 'darwin') return run(program, [link]);
  // A Mac takes a moment to know what is open when it was not the one who opened it. It would open another.
  const known = ['find', 'bundleid=app.lume.desktop'];
  for (let left = 60; !(await run('lsappinfo', known)).stdout.trim(); left -= 1) {
    if (left === 0) throw new Error('The system does not know that Lume is open');
    await wait(500);
  }
  return system.visit(link);
}

export const soon = (what, promise, seconds = 15) =>
  Promise.race([
    promise,
    wait(seconds * 1_000, undefined, { ref: false }).then(() => {
      throw new Error(`Never happened: ${what}`);
    }),
  ]);
export const photograph = async (name) => {
  if (pictures) await system.photograph(join(pictures, `${name}.png`)).catch(console.error);
};
