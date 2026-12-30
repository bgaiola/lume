import path from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

import { oldestBrowsers } from '../../scripts/site/browsers.mjs';
import { siteHtml } from '../../scripts/site/html.mjs';
import { licenses } from '../../scripts/site/licenses.mjs';

import { legalSlugs } from './src/legal/links';

const site = 'https://lumeapp.es';

/** What programs look for in a public site. Written with each build, so that nothing in it gets old. */
function forPrograms(): Plugin {
  const inAYear = new Date(Date.now() + 365 * 24 * 60 * 60_000).toISOString();
  const front = { es: '/', pt: '/?lang=pt', en: '/?lang=en' };
  const alternates = Object.entries(front).map(
    ([language, page]) =>
      `    <xhtml:link rel="alternate" hreflang="${language}" href="${site}${page}"/>`,
  );
  const files = {
    // RFC 9116: where to write when somebody finds a flaw.
    '.well-known/security.txt': [
      'Contact: mailto:info@prosolid3d.com',
      `Expires: ${inAYear}`,
      'Preferred-Languages: es, en, pt',
      `Canonical: ${site}/.well-known/security.txt`,
      `Policy: ${site}/seguridad`,
    ],
    'robots.txt': ['User-agent: *', 'Allow: /', `Sitemap: ${site}/sitemap.xml`],
    'sitemap.xml': [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
      ...Object.values(front).flatMap((page) => [
        `  <url>`,
        `    <loc>${site}${page}</loc>`,
        ...alternates,
        `  </url>`,
      ]),
      ...legalSlugs.map((slug) => `  <url><loc>${site}/${slug}</loc></url>`),
      '</urlset>',
    ],
  };
  return {
    name: 'lume-for-programs',
    apply: 'build',
    generateBundle() {
      for (const [fileName, lines] of Object.entries(files)) {
        this.emitFile({ type: 'asset', fileName, source: `${lines.join('\n')}\n` });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), siteHtml('lume-app'), licenses(), forPrograms()],
  envDir: path.resolve(__dirname, '../../'),
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5174,
    strictPort: true,
  },
  build: { target: oldestBrowsers },
  optimizeDeps: {
    include: ['@lume/protocol', '@lume/shared'],
  },
});
