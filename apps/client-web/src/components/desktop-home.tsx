import { type DesktopPlatform } from '@lume/protocol';
import { LanguageChoice, t } from '@lume/ui';
import { useEffect, useState } from 'react';

import { CodeEntry } from './code-entry';
import { OutsideLink } from './outside-link';

import { API_BASE, fetchVersions } from '@/lib/api';
import { deviceInfo, openExternal } from '@/lib/desktop-share';
import { Page } from '@/session/page';

const panelUrl = 'https://app.lumeapp.es/';

/** The application when it is opened by itself, without a link. */
export function DesktopHome(): JSX.Element {
  const [newer, setNewer] = useState<{ version: string; platform: DesktopPlatform } | null>(null);
  const [version, setVersion] = useState('');

  useEffect(() => {
    void (async () => {
      const device = await deviceInfo();
      setVersion(device.version);
      const platform = installerFor(device.platform);
      const latest = (await fetchVersions()).versions[platform];
      if (latest && isNewer(latest, device.version)) {
        setNewer({ version: latest, platform });
      }
    })().catch(() => undefined); // Without connection there is nothing to announce.
  }, []);

  return (
    <Page
      aside={
        <button
          type="button"
          className="action-secondary"
          onClick={() => void openExternal(panelUrl)}
        >
          {t('Soy técnico')}
        </button>
      }
    >
      <main className="frame narrow">
        <h1 className="page-title">{t('Recibir ayuda')}</h1>
        <p className="my-5 text-ink-secondary">
          {t('Escribe el código que te ha dado tu técnico.')}
        </p>
        <CodeEntry />
        {newer && (
          <p className="aside-note" role="status">
            {t('Hay una versión más nueva de Lume, la {version}.', { version: newer.version })}{' '}
            <OutsideLink to={`${API_BASE}/downloads/desktop/${newer.platform}`}>
              {t('Descargarla')}
            </OutsideLink>
          </p>
        )}
        <p className="mt-8">
          <LanguageChoice />
        </p>
        <p className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm text-ink-secondary">
          {version && <span>{t('Versión {version}', { version })}</span>}
          <OutsideLink to="/seguridad">{t('Seguridad y abusos')}</OutsideLink>
          <OutsideLink to="/privacidad">{t('Privacidad')}</OutsideLink>
        </p>
      </main>
    </Page>
  );
}

const installerFor = (platform: 'windows' | 'macos' | 'linux'): DesktopPlatform =>
  platform === 'windows' ? 'windows-x64' : platform === 'macos' ? 'macos-arm64' : 'linux-x64';

/** `0.4.10` is newer than `0.4.9`. What follows a dash is a repackaging of the same version. */
export function isNewer(candidate: string, current: string): boolean {
  const numbers = (version: string) =>
    (version.split('-')[0] ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [numbers(candidate), numbers(current)];
  const at = a.findIndex((part, index) => part !== (b[index] ?? 0));
  return at >= 0 && (a[at] ?? 0) > (b[at] ?? 0);
}
