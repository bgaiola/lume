import { readFileSync } from 'node:fs';

const file = new URL('../../render.yaml', import.meta.url);

/**
 * The headers a public site has to send, read from the file its host reads.
 *
 * @param {'lume-panel' | 'lume-app'} service
 * @returns {Record<string, string>}
 */
export function siteHeaders(service) {
  const block = readFileSync(file, 'utf8')
    .split(/^ {2}- type: web$/m)
    .find((part) => part.includes(`name: ${service}\n`));
  const headers = {};
  const pattern = /- path: \/\*\n\s+name: (\S+)\n\s+value: (?:>-\n((?:\s{10,}.+\n?)+)|(.+))/g;
  for (const [, name, folded, plain] of block?.matchAll(pattern) ?? []) {
    headers[name] = (folded ?? plain)
      .trim()
      .replace(/\s*\n\s*/g, ' ')
      .replace(/^(["'])(.*)\1$/, '$2');
  }
  if (!headers['Content-Security-Policy']) {
    throw new Error(`render.yaml has no policy for ${service}.`);
  }
  return headers;
}
