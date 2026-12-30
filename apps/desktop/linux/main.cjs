// The customer application for Linux. The page is local and complete, so nothing that arrives from the
// network can bring code. Everything that touches the computer is in the helper.
const {
  app,
  BrowserWindow,
  ipcMain,
  net,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  shell,
} = require('electron');
const { dirname, join, resolve, sep } = require('node:path');
const { pathToFileURL } = require('node:url');
const { Helper } = require('./helper.cjs');
const { isStart, policy, start } = require('./page.cjs');
const { servers } = require('./package.json');

const web = join(__dirname, 'web');
const rules = policy(servers);

/** In a small screen, with room for its title. */
const size = ({ workArea }) => ({
  width: Math.min(900, workArea.width),
  height: Math.min(720, workArea.height - 48),
});
const smallest = { width: 480, height: 440 };
/** While sharing: small, always visible and in a corner. */
const compact = { width: 380, height: 560, margin: 16 };

const helper = new Helper(join(process.resourcesPath, 'lume-window-helper'));
/** What the page asks the helper. The rest of its commands are answered here. */
const native = new Set([
  'share_windows',
  'share_displays',
  'begin_share',
  'begin_display_share',
  'share_frame',
  'switch_display',
  'end_share',
  'grant_control',
  'revoke_control',
  'manual_input',
  'grant_clipboard',
  'revoke_clipboard',
  'clipboard_read',
  'clipboard_write',
  'file_begin',
  'file_write',
  'file_finish',
  'file_cancel',
]);

protocol.registerSchemesAsPrivileged([
  { scheme: 'lume', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

async function serve({ method, url }) {
  const { hostname, pathname } = new URL(url);
  const name = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  const path = resolve(web, `.${name}`);
  if (method !== 'GET' || hostname !== 'app' || !path.startsWith(web + sep)) {
    return new Response(null, { status: 404 });
  }
  const file = await net.fetch(pathToFileURL(path).href);
  const type = file.headers.get('content-type') ?? 'application/octet-stream';
  return new Response(file.body, {
    headers: {
      'Content-Type': type,
      'Content-Security-Policy': rules,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** In the pixels of the screen, like the helper. */
function area({ nativeOrigin, bounds, scaleFactor }) {
  const { x, y } = nativeOrigin ?? bounds;
  return [x, y, bounds.width * scaleFactor, bounds.height * scaleFactor];
}
const touches = ([ax, ay, aw, ah], [bx, by, bw, bh]) =>
  ax < bx + bw - 1 && bx < ax + aw - 1 && ay < by + bh - 1 && by < ay + ah - 1;

function openWindow(code) {
  const win = new BrowserWindow({
    ...size(screen.getPrimaryDisplay()),
    minWidth: smallest.width,
    minHeight: smallest.height,
    title: 'Lume',
    icon: join(process.resourcesPath, '..', 'icon.png'),
    backgroundColor: '#f6f5f3',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      // It keeps showing the screen while the person works in another window.
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  const page = win.webContents;
  win.removeMenu();
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.on('will-navigate', (event) => {
    if (!isStart(event.url)) event.preventDefault();
  });

  // Whatever was shared belonged to the page that is leaving, and the next one starts with the window as it
  // always is.
  const stop = () => {
    void helper.own({ command: 'stop' }).catch(() => undefined);
    restore();
  };
  let before;
  // While something is shown the screen stays on, although nobody touches this computer. Whoever looks at it is
  // somewhere else, and when it comes back it can ask for a password.
  let awake;
  page.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) stop();
  });
  page.on('render-process-gone', (_event, { reason }) => {
    stop();
    if (reason !== 'clean-exit') setTimeout(() => win.isDestroyed() || open(), 1_000);
  });

  async function shrink() {
    awake ??= powerSaveBlocker.start('prevent-display-sleep');
    const shared = await helper.own({ command: 'shared_area' });
    const here = screen.getDisplayMatching(win.getBounds());
    const hidden = [here, ...screen.getAllDisplays()].find(
      (display) => !shared || !touches(area(display), shared),
    );
    const chosen = hidden ?? here;
    // Once it is small, it stays where the person left it.
    if (before && chosen === here) return;
    const { x, y, width, height } = chosen.workArea;
    before ??= { bounds: win.getNormalBounds(), maximized: win.isMaximized() };
    win.unmaximize();
    win.setMinimumSize(compact.width - 40, compact.height - 100);
    win.setAlwaysOnTop(true);
    win.setBounds({
      x: x + width - compact.width - compact.margin,
      y: y + height - compact.height - compact.margin,
      width: compact.width,
      height: compact.height,
    });
  }
  function restore() {
    if (awake !== undefined) powerSaveBlocker.stop(awake);
    awake = undefined;
    if (!before) return;
    win.setAlwaysOnTop(false);
    win.setMinimumSize(smallest.width, smallest.height);
    win.setBounds(before.bounds);
    if (before.maximized) win.maximize();
    before = undefined;
  }

  const own = {
    device_info: () => ({ platform: 'linux', version: app.getVersion(), elevated: false }),
    sharing_window: (args) => (args.compact === true ? shrink() : restore()),
    restart_elevated: () => Promise.reject(new Error('Not available on this system')),
    open_external: async ({ url }) => {
      await helper.own({ command: 'may_open', url });
      await shell.openExternal(url);
    },
    file_reveal: async ({ token }) => {
      const file = await helper.own({ command: 'file_path', token });
      // Without a desktop environment, Electron would open the folder above.
      if (process.env.XDG_CURRENT_DESKTOP) shell.showItemInFolder(file);
      else if (await shell.openPath(dirname(file))) throw new Error('Folder unavailable');
    },
  };
  ipcMain.handle('lume:assistance', (event, command, given) => {
    const frame = event.senderFrame;
    if (!frame || frame !== page.mainFrame || !isStart(frame.url)) {
      throw new Error('Open the customer application');
    }
    const { bytes, ...args } = Object(given);
    if (Object.hasOwn(own, command)) return own[command](args);
    if (!native.has(command)) throw new Error('Unknown action');
    const answer = helper.page({ ...args, command }, win.isFocused(), bytes);
    // The small window can be in the monitor that is shown from now on.
    if (command === 'switch_display') {
      void answer.then(() => before && shrink()).catch(() => undefined);
    }
    return answer;
  });

  function open(code) {
    void win.loadURL(code ? `${start}?code=${code}` : start);
  }
  open(code);
  return {
    show(code) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      if (!code) return;
      if (isStart(page.getURL()) && !page.isLoading()) page.send('lume:open-code', code);
      else open(code);
    },
  };
}

/** The microphone, for the voice call, and nothing else. */
function limitPermissions({ defaultSession }) {
  const local = (address) => address.startsWith('lume://app/');
  defaultSession.setPermissionRequestHandler((_page, permission, answer, details) => {
    const only = details.mediaTypes?.every((type) => type === 'audio') ?? false;
    const ours = details.isMainFrame && local(details.requestingUrl);
    answer(permission === 'media' && only && ours);
  });
  defaultSession.setPermissionCheckHandler(
    (_page, permission, origin, details) =>
      permission === 'media' && details.mediaType === 'audio' && local(`${origin}/`),
  );
}

async function run() {
  protocol.handle('lume', serve);
  limitPermissions(session);
  // Chromium would download a dictionary, although no page uses it.
  session.defaultSession.setSpellCheckerLanguages([]);
  session.defaultSession.setSpellCheckerEnabled(false);
  const code = (argv) => helper.own({ command: 'code_in', arguments: argv.slice(1) });
  const window = openWindow(await code(process.argv).catch(() => undefined));
  app.on('second-instance', async (_event, argv) => {
    window.show(await code(argv).catch(() => undefined));
  });
}

app.on('window-all-closed', () => app.quit());
if (app.requestSingleInstanceLock()) {
  void app.whenReady().then(run);
} else {
  app.quit();
}
