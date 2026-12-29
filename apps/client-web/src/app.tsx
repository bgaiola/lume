import { normalizeSessionCode } from '@lume/shared';
import { t } from '@lume/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { CookieConsentBanner } from './components/cookie-consent-banner';
import { DesktopHome } from './components/desktop-home';
import { LandingPage } from './components/landing-page';
import { LegalDocPage, resolveLegalDoc } from './components/legal';
import { isDesktop, onOpenCode } from './lib/desktop-share';
import { Notice } from './session/notice';
import { Visit } from './session/visit';

/** What the address asks for: a session, or the front page. */
function readAddress(): { code: string | null; asked: boolean } {
  const raw = isDesktop
    ? new URLSearchParams(window.location.search).get('code')
    : window.location.pathname.split('/').find(Boolean);
  return { code: raw ? normalizeSessionCode(raw) : null, asked: Boolean(raw) };
}

export function App(): JSX.Element {
  // Before anything else, or `/privacidad` would be taken for a code.
  const legal = useMemo(() => (isDesktop ? null : resolveLegalDoc(window.location.pathname)), []);
  const address = useMemo(readAddress, []);
  const [opened, setOpened] = useState<string | null>(null);
  const [inside, setInside] = useState(false);
  const code = opened ?? address.code;

  // A link opened while the application was already running. It never takes
  // anybody out of a session by itself.
  const [link, setLink] = useState<string | null>(null);
  useEffect(
    () => (isDesktop ? onOpenCode((raw) => setLink(normalizeSessionCode(raw))) : undefined),
    [],
  );
  const follow = useCallback(() => {
    setOpened(link);
    setLink(null);
  }, [link]);
  useEffect(() => {
    if (link && (!inside || link === code)) {
      follow();
    }
  }, [link, inside, code, follow]);

  if (legal) {
    return <LegalDocPage doc={legal} />;
  }
  if (code) {
    return (
      <>
        {link && inside && link !== code && (
          <div role="alert" className="other-link">
            <p>
              {t('Se ha abierto un enlace a otra sesión, la {code}. Para entrar hay que salir de esta.', {
                code: link,
              })}
            </p>
            <button type="button" className="action-secondary" onClick={() => setLink(null)}>
              {t('Seguir aquí')}
            </button>
            <button type="button" className="action-secondary" onClick={follow}>
              {t('Ir a la otra')}
            </button>
          </div>
        )}
        <Visit key={code} code={code} onInside={setInside} />
      </>
    );
  }
  if (address.asked) {
    return (
      <Notice
        title={t('Ese código no está bien')}
        text={t('Son 5 letras y números. Compruébalo con tu técnico.')}
        another
      />
    );
  }
  if (isDesktop) {
    return <DesktopHome />;
  }
  return (
    <>
      <LandingPage />
      <CookieConsentBanner />
    </>
  );
}
