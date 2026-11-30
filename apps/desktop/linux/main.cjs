const { app, BrowserWindow, ipcMain, net, protocol, session } = require('electron');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { resolve, sep, join } = require('node:path');
const { pathToFileURL } = require('node:url');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'lume',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);
const start = 'lume://app/support/index.html';
const actions = new Set([
  'begin_share',
  'end_share',
  'share_frame',
  'share_windows',
  'grant_control',
  'revoke_control',
  'manual_input',
]);

function windowBridge(win) {
  let child;
  const queue = [];
  function close() {
    child?.kill();
    child = undefined;
    queue.splice(0).forEach((job) => job.reject(new Error('Session ended')));
  }
  win.on('closed', close);
  win.webContents.on('render-process-gone', close);
  win.webContents.on('did-start-navigation', (_e, _url, sameDocument, mainFrame) => {
    if (mainFrame && !sameDocument) close();
  });
  ipcMain.handle('lume:assistance', async (e, command, args) => {
    const page = e.senderFrame;
    if (
      !page ||
      page !== win.webContents.mainFrame ||
      !actions.has(command) ||
      page.url.split('?')[0] !== start ||
      !args ||
      typeof args !== 'object'
    )
      throw new Error('Local session required');
    if (!child) {
      const processChild = spawn(join(__dirname, 'lume-window-helper'), [String(process.pid)], {
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      child = processChild;
      const lines = createInterface({ input: processChild.stdout });
      processChild.on('exit', () => {
        if (child === processChild) close();
      });
      processChild.on('error', () => {
        if (child === processChild) close();
      });
      processChild.stdin.on('error', () => {
        if (child === processChild) close();
      });
      lines.on('line', (line) => {
        if (child !== processChild) return;
        const next = queue.shift();
        if (!next) return;
        try {
          const response = JSON.parse(line);
          if ('Err' in response) throw new Error(response.Err);
          next.resolve(
            next.frame ? Uint8Array.from(Buffer.from(response.Ok, 'base64')).buffer : response.Ok,
          );
        } catch (error) {
          next.reject(error);
        }
      });
    }
    if (queue.length > 20) throw new Error('Window busy');
    const message = { ...args, command };
    if (['begin_share', 'grant_control', 'manual_input'].includes(command))
      message.focused = win.isFocused();
    const line = JSON.stringify(message);
    if (line.length > 1024) throw new Error('Invalid action');
    return new Promise((resolve, reject) => {
      queue.push({ resolve, reject, frame: command === 'share_frame' });
      child.stdin.write(line + '\n');
    });
  });
}

app.whenReady().then(() => {
  const root = join(__dirname, 'web');
  protocol.handle('lume', (request) => {
    const u = new URL(request.url);
    if (u.hostname !== 'app' || request.method !== 'GET')
      return new Response(null, { status: 403 });
    let path = resolve(root, '.' + decodeURIComponent(u.pathname));
    if (path !== root && !path.startsWith(root + sep)) return new Response(null, { status: 403 });
    if (u.pathname === '/' || !u.pathname.split('/').pop().includes('.'))
      path = join(root, 'index.html');
    return net.fetch(pathToFileURL(path).href);
  });
  const win = new BrowserWindow({
    width: 900,
    height: 720,
    minWidth: 480,
    title: 'Lume',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin !== new URL(start).origin || !url.startsWith('lume://app/'))
      e.preventDefault();
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false),
  );
  // Local files supply the complete UI. Remote responses cannot introduce scripts.
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ['lume://app/*'] },
    (details, callback) => {
      const connections = require('./origins.json');
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' " +
              connections.join(' ') +
              "; object-src 'none'; frame-src 'none'; base-uri 'self'",
          ],
        },
      });
    },
  );
  windowBridge(win);
  void win.loadURL(start);
});
app.on('window-all-closed', () => app.quit());
