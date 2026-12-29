import { z } from 'zod';

// Zod goes faster by writing code while it runs. Our pages do not allow that, and
// only asking leaves an error in the browser's console. It asks when a schema is
// made, so every file takes `z` from here.
if ('document' in globalThis) {
  z.config({ jitless: true });
}

export { z };
