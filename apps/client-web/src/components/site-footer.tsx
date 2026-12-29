import { LumeMark } from '@lume/ui';

import { LEGAL_LINKS } from '@/legal/links';
import { COMPANY, formattedAddress } from '@/lib/company';

/** Who is behind the service, on every page, as the law asks. */
export function SiteFooter(): JSX.Element {
  return (
    <footer className="site-footer">
      <div className="frame">
        <div>
          <span className="wordmark">
            <LumeMark size={25} />
            Lume
          </span>
          <p>
            Un servicio de{' '}
            <a className="underline" href={COMPANY.website}>
              {COMPANY.legalName}
            </a>{' '}
            ({COMPANY.tradeName}), NIF {COMPANY.taxId}.
            <br />
            {formattedAddress()}.
            <br />
            <a className="underline" href={`mailto:${COMPANY.email}`}>
              {COMPANY.email}
            </a>
          </p>
        </div>
        <nav aria-label="Información legal y seguridad">
          {LEGAL_LINKS.map(({ slug, label }) => (
            <a key={slug} href={`/${slug}`}>
              {label}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}
