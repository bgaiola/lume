import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const dev = process.argv.includes('--dev');
const env = { ...process.env };
if (!dev && !process.argv.includes('--local')) {
  Object.assign(env, {
    VITE_API_URL: 'https://api.lumeapp.es',
    VITE_SIGNALING_URL: 'wss://signaling.lumeapp.es',
    VITE_CLIENT_PUBLIC_URL: 'https://lumeapp.es',
    VITE_CLIENT_API_URL: 'https://api.lumeapp.es',
    VITE_CLIENT_SIGNALING_URL: 'wss://signaling.lumeapp.es',
  });
} else {
  Object.assign(env, {
    VITE_API_URL: 'http://localhost:3000',
    VITE_SIGNALING_URL: 'ws://localhost:3001',
    VITE_CLIENT_PUBLIC_URL: 'http://localhost:5174',
    VITE_CLIENT_API_URL: 'http://localhost:3000',
    VITE_CLIENT_SIGNALING_URL: 'ws://localhost:3001',
  });
}
function pnpm(...args) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd,
    env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
pnpm('exec', 'turbo', 'run', 'build', '--filter=@lume/webrtc');
pnpm('--filter', '@lume/web', 'run', 'build');
pnpm(
  '--filter',
  '@lume/client-web',
  'exec',
  'vite',
  'build',
  '--base=./',
  '--outDir',
  '../web/dist/support',
  '--emptyOutDir',
);
if (dev)
  pnpm(
    '--filter',
    '@lume/web',
    'exec',
    'vite',
    'preview',
    '--host',
    '127.0.0.1',
    '--port',
    '5175',
    '--strictPort',
  );
