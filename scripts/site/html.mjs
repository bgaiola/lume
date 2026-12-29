import { siteHeaders } from './headers.mjs';

/**
 * What a public site carries inside its page, besides what its host sends: the
 * version it was made from, and the same security policy. The policy holds even
 * if somebody forgets it in the host, except for who may frame the page, which
 * only a header can say. Render sets both variables. Other builds talk to other
 * services, and have a policy of their own or none.
 *
 * @param {'lume-panel' | 'lume-app'} service
 * @returns {import('vite').Plugin}
 */
export function siteHtml(service) {
  return {
    name: 'lume-site-html',
    apply: () => Boolean(process.env.RENDER),
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: {
          'http-equiv': 'Content-Security-Policy',
          content: siteHeaders(service)['Content-Security-Policy'].replace(
            /;\s*frame-ancestors[^;]*/,
            '',
          ),
        },
        injectTo: 'head-prepend',
      },
      {
        tag: 'meta',
        attrs: { name: 'lume-release', content: process.env.RENDER_GIT_COMMIT ?? 'unknown' },
      },
    ],
  };
}
