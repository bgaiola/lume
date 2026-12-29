import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { type LegalDocument } from '@/legal/document';
import { documents } from '@/legal/legal-page';
import { legalSlug, legalSlugs } from '@/legal/links';
import { providers } from '@/legal/providers';
import { plans } from '@/lib/plans';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

function wordsOf({ title, intro, sections }: LegalDocument): string[] {
  return [
    title,
    intro,
    ...sections.flatMap((section) => [
      section.title,
      ...section.blocks.flatMap((block) =>
        typeof block === 'string'
          ? [block]
          : block.type === 'table'
            ? [...block.head, ...block.rows.flat()]
            : block.type === 'note'
              ? [block.text]
              : block.items,
      ),
    ]),
  ];
}
const all = Object.entries(documents).map(([slug, doc]) => ({ slug, words: wordsOf(doc) }));
const textOf = (slug: string) => all.find((doc) => doc.slug === slug)?.words.join('\n') ?? '';

function sources(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const file = path.join(folder, name);
    return statSync(file).isDirectory() ? sources(file) : /\.tsx?$/.test(name) ? [file] : [];
  });
}

describe('the legal texts', () => {
  it('lists every document once, and each address opens its own', () => {
    expect([...legalSlugs].sort()).toEqual(Object.keys(documents).sort());
    for (const slug of legalSlugs) {
      expect(legalSlug(`/${slug}`)).toBe(slug);
      expect(legalSlug(`/${slug.toUpperCase()}/`)).toBe(slug);
    }
  });

  it('never takes the code of a session for a document, or the other way round', () => {
    expect(legalSlug('/')).toBeNull();
    expect(legalSlug('/ABC23')).toBeNull();
    // Five characters of the alphabet of codes would open a session.
    for (const slug of legalSlugs) {
      expect(slug).not.toMatch(/^[a-z0-9]{5}$/);
    }
  });

  it('only links to pages that exist', () => {
    const places = [
      '/#descargas',
      '/#precios',
      '/licencias.txt',
      ...legalSlugs.map((slug) => `/${slug}`),
    ];
    for (const { slug, words } of all) {
      const links = words.flatMap((text) => [...text.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]));
      for (const link of links) {
        const known =
          /^(mailto:\S+@\S+|https:\/\/\S+)$/.test(link ?? '') || places.includes(link ?? '');
        expect(known, `${slug} links to ${link}`).toBe(true);
      }
    }
  });

  it('names everything that is kept in a browser', () => {
    const folders = [
      'apps/web/src',
      'apps/client-web/src',
      'packages/ui/src',
      'packages/webrtc/src',
    ];
    const names = new Set(
      folders
        .flatMap((folder) => sources(path.join(root, folder)))
        .filter((file) => !file.includes('/legal/'))
        .map((file) => readFileSync(file, 'utf8'))
        .filter((code) => /localStorage|sessionStorage|getDirectory\(/.test(code))
        .flatMap((code) =>
          [...code.matchAll(/['"`](lume-[a-z]+-?)/g)].map((match) => match[1] ?? ''),
        ),
    );
    expect(names.size).toBeGreaterThan(5);
    const missing = [...names].filter(
      (name) => !textOf('cookies').includes(name.replace(/-$/, '')),
    );
    expect(missing).toEqual([]);
  });

  it('says the same prices and the same companies everywhere', () => {
    for (const { name, price } of plans) {
      expect(textOf('condiciones')).toContain(`${name}\n${price}`);
    }
    for (const { name } of providers) {
      expect(textOf('privacidad')).toContain(name);
      expect(textOf('encargado-tratamiento')).toContain(name);
    }
  });

  it('has none of the dashes that people do not type', () => {
    for (const { slug, words } of all) {
      expect(
        words.filter((text) => /[—–]/.test(text)),
        slug,
      ).toEqual([]);
    }
  });
});
