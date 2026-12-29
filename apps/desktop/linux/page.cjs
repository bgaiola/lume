// The page of the window: where it is, what it can load and who it can talk to. The window for Windows and
// macOS has the same in src-tauri, and page.test.cjs compares them.
const start = 'lume://app/index.html';
/** The page writes what it likes after its own name: the session and the language. */
const isStart = (address) => ['lume://app/', start].includes(address.split(/[?#]/)[0]);

const servers = {
  public: ['https://api.lumeapp.es', 'https://signaling.lumeapp.es', 'wss://signaling.lumeapp.es'],
  local: ['http://localhost:3000', 'http://localhost:3001', 'ws://localhost:3001'],
};
/** @param {keyof typeof servers} whose */
const policy = (whose) =>
  [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    `connect-src 'self' ${servers[whose].join(' ')}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

module.exports = { isStart, policy, start };
