import { language, t, Wordmark } from '@lume/ui';
import { ArrowLeft } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';

import { avisoLegal } from './aviso-legal';
import { cambiarDeProveedor } from './cambiar-de-proveedor';
import { condiciones } from './condiciones';
import { cookies } from './cookies';
import { type LegalBlock, type LegalDocument } from './document';
import { encargadoTratamiento } from './encargado-tratamiento';
import { type LegalSlug } from './links';
import { privacidad } from './privacidad';
import { seguridad } from './seguridad';

import { SiteFooter } from '@/components/site-footer';
import { COMPANY } from '@/lib/company';

export const documents: Readonly<Record<LegalSlug, LegalDocument>> = {
  'aviso-legal': avisoLegal,
  privacidad: privacidad,
  cookies: cookies,
  condiciones: condiciones,
  'encargado-tratamiento': encargadoTratamiento,
  'cambiar-de-proveedor': cambiarDeProveedor,
  seguridad: seguridad,
};

export default function LegalPage({ slug }: { slug: LegalSlug }): JSX.Element {
  const { title, intro, sections } = documents[slug];
  useEffect(() => {
    document.title = `${title} · Lume`;
    // The address may ask for one section, and it was not there when the page opened.
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [title]);
  return (
    <>
      <header className="masthead">
        <div className="frame masthead-inner">
          <a href="/" aria-label={t('Lume, inicio')}>
            <Wordmark />
          </a>
          <a href="/" className="text-link">
            <ArrowLeft size={16} aria-hidden /> {t('Inicio')}
          </a>
        </div>
      </header>
      {language() !== 'es' && (
        <p className="frame legal-note">
          {t('Este texto solo existe en español, que es la versión que vale.')}
        </p>
      )}
      <main className="frame legal" lang="es">
        <h1 className="page-title">{title}</h1>
        <p className="legal-intro">{intro}</p>
        <p className="text-ink-secondary">Última revisión: {COMPANY.lastUpdated}.</p>
        {sections.map((section, index) => (
          <section key={section.title} id={`s${index + 1}`} aria-labelledby={`t${index + 1}`}>
            <h2 id={`t${index + 1}`}>
              {index + 1}. {section.title}
            </h2>
            {section.blocks.map((block, position) => (
              <Block key={position} block={block} />
            ))}
          </section>
        ))}
      </main>
      <SiteFooter />
    </>
  );
}

function Block({ block }: { block: LegalBlock }): JSX.Element {
  if (typeof block === 'string') {
    return <p>{linked(block)}</p>;
  }
  if (block.type === 'note') {
    return <p className="legal-note">{linked(block.text)}</p>;
  }
  if (block.type === 'table') {
    return (
      <table>
        <thead>
          <tr>
            {block.head.map((name) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map(([name = '', ...cells]) => (
            <tr key={name}>
              <th scope="row">{linked(name)}</th>
              {cells.map((cell, index) => (
                // On a phone each row is a block, and every cell says what it is.
                <td key={index} data-head={block.head[index + 1]}>
                  {linked(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  const List = block.type === 'ordered' ? 'ol' : 'ul';
  return (
    <List>
      {block.items.map((item) => (
        <li key={item}>{linked(item)}</li>
      ))}
    </List>
  );
}

/** `[words](address)` inside a text. */
export function linked(text: string): ReactNode {
  const [first, ...rest] = text.split(/\[([^\]]+)\]\(([^)]+)\)/);
  return (
    <>
      {first}
      {rest.map((piece, index) =>
        index % 3 === 0 ? (
          <a key={index} href={rest[index + 1]}>
            {piece}
          </a>
        ) : index % 3 === 2 ? (
          piece
        ) : null,
      )}
    </>
  );
}
