// Closes the application: `node pack.mjs <folder with its code> <folder of the application> <version>`.
import { createPackage } from '@electron/asar';
import { FuseV1Options as Fuse, FuseVersion, flipFuses } from '@electron/fuses';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv, env } from 'node:process';

const [code, app, version] = argv.slice(2);
const manifest = join(code, 'package.json');
const servers = env.LUME_LOCAL_BUILD === '1' ? 'local' : 'public';
const about = { ...JSON.parse(await readFile(manifest)), version, servers };
await writeFile(manifest, JSON.stringify(about));
await createPackage(code, join(app, 'resources', 'app.asar'));

// Electron leaves these doors open for developers. Through them, another program could run its own code
// with the name and the permissions of this one. A new door in a later version stops the build here.
await flipFuses(join(app, 'lume'), {
  version: FuseVersion.V1,
  strictlyRequireAllFuses: true,
  [Fuse.RunAsNode]: false,
  [Fuse.EnableNodeOptionsEnvironmentVariable]: false,
  [Fuse.EnableNodeCliInspectArguments]: false,
  [Fuse.OnlyLoadAppFromAsar]: true,
  [Fuse.GrantFileProtocolExtraPrivileges]: false,
  // There are no cookies to encrypt. Linux has no way to check the archive nor a snapshot of its own.
  [Fuse.EnableCookieEncryption]: false,
  [Fuse.EnableEmbeddedAsarIntegrityValidation]: false,
  [Fuse.LoadBrowserProcessSpecificV8Snapshot]: false,
  [Fuse.WasmTrapHandlers]: true,
});
