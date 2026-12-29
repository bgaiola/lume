import { LanguageChoice, later, LumeMark, rich, t } from '@lume/ui';

import { legalSlugs, type LegalSlug } from '@/legal/links';
import { COMPANY, formattedAddress } from '@/lib/company';

const names: Readonly<Record<LegalSlug, string>> = {
  'aviso-legal': later('Aviso legal'),
  privacidad: later('Privacidad'),
  cookies: later('Cookies'),
  condiciones: later('Condiciones de contratación'),
  'encargado-tratamiento': later('Encargo del tratamiento'),
  'cambiar-de-proveedor': later('Cambiar de proveedor'),
  seguridad: later('Seguridad y abusos'),
};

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
            {rich('Un servicio de {company} ({brand}), NIF {number}.', {
              company: (
                <a className="underline" href={COMPANY.website}>
                  {COMPANY.legalName}
                </a>
              ),
              brand: COMPANY.tradeName,
              number: COMPANY.taxId,
            })}
            <br />
            {formattedAddress()}.
            <br />
            <a className="underline" href={`mailto:${COMPANY.email}`}>
              {COMPANY.email}
            </a>
          </p>
          <LanguageChoice />
        </div>
        <nav aria-label={t('Información legal y seguridad')}>
          {legalSlugs.map((slug) => (
            <a key={slug} href={`/${slug}`}>
              {t(names[slug])}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}
