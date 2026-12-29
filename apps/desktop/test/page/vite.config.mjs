import { fileURLToPath } from 'node:url';

import { describePackage, writeNotice } from '../../../../scripts/site/licenses.mjs';

const at = (place) => fileURLToPath(new URL(place, import.meta.url));
/** What the list of components of an installer always has, because the page of the customer does. */
const others = ['apps/client-web/node_modules/react', 'packages/protocol/node_modules/zod'];

/** Leaves the page where the application takes the one of the customer from. */
export default {
  root: at('.'),
  base: './',
  build: { outDir: '../../dist', emptyOutDir: true, target: 'es2022' },
  plugins: [
    {
      name: 'lume-notice',
      generateBundle() {
        const parts = others.map((folder) => describePackage(at(`../../../../${folder}`)));
        this.emitFile({ type: 'asset', fileName: 'licencias.txt', source: writeNotice(parts) });
      },
    },
  ],
};
