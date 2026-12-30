// Builds the customer's page for the application, which carries all of it inside: nothing that arrives from
// the network can bring code. It is left in apps/desktop/dist.
//
//   --local  to talk to the servers of this computer
//   --dev    the same, and then serves it for `tauri dev`
import { spawnSync } from 'node:child_process';
import { env, execPath, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const place = ['--outDir', '../desktop/dist'];
const dev = process.argv.includes('--dev');
const servers =
  dev || process.argv.includes('--local')
    ? {
        VITE_CLIENT_PUBLIC_URL: 'http://localhost:5174',
        VITE_CLIENT_API_URL: 'http://localhost:3000',
        VITE_CLIENT_SIGNALING_URL: 'ws://localhost:3001',
      }
    : {
        VITE_CLIENT_PUBLIC_URL: 'https://lumeapp.es',
        VITE_CLIENT_API_URL: 'https://api.lumeapp.es',
        VITE_CLIENT_SIGNALING_URL: 'wss://signaling.lumeapp.es',
      };

function pnpm(...args) {
  const result = spawnSync(execPath, [env.npm_execpath, ...args], {
    cwd,
    env: { ...env, ...servers },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) exit(result.status ?? 1);
}
const vite = (...args) => pnpm('--filter', '@lume/client-web', 'exec', 'vite', ...args);

// What the page is made of, without the page.
pnpm('exec', 'turbo', 'run', 'build', '--filter=@lume/client-web^...');
// It opens its files from its own folder, wherever the application has it.
vite('build', '--base=./', '--emptyOutDir', ...place);
if (dev) vite('preview', ...place, '--host', '127.0.0.1', '--port', '5175', '--strictPort');
