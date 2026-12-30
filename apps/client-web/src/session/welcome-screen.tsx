import { type SessionInfoResponse } from '@lume/protocol';
import { LanguageChoice, rich, t } from '@lume/ui';
import { Camera, Monitor } from 'lucide-react';
import { useId, useRef, useState } from 'react';

import { type CustomerSession } from './customer-session';
import { type Device } from './device';
import { Page } from './page';
import { pickCamera, pickScreen, type Picked } from './pick';
import { SourcePicker, type Choice } from './source-picker';

import { OutsideLink } from '@/components/outside-link';
import { isDesktop } from '@/lib/desktop-share';
import { env } from '@/lib/env';

/** Who is going to help, what they will see, and a last chance to think about it. */
export function WelcomeScreen({
  info,
  device,
  entering,
  error,
  onEnter,
}: {
  info: SessionInfoResponse;
  device: Device;
  entering: boolean;
  error: string | null;
  onEnter: () => Promise<CustomerSession | null>;
}): JSX.Element {
  const [sure, setSure] = useState(false);
  const [unsure, setUnsure] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const boxId = useId();
  const who = <strong>{info.hostName}</strong>;

  const confirmed = (): boolean => {
    setTrouble(null);
    if (!sure) {
      setUnsure(true);
      box.current?.focus();
    }
    return sure;
  };

  /** Picking comes first: a browser only allows it right after the click. */
  const enterShowing = async (pick: () => Promise<Picked | null>) => {
    if (!confirmed()) {
      return;
    }
    let picked: Picked | null;
    try {
      picked = await pick();
    } catch (problem) {
      setTrouble(problem instanceof Error ? problem.message : String(problem));
      return;
    }
    if (!picked) {
      return;
    }
    const session = await onEnter();
    if (session) {
      await session.show(picked.stream, picked.source, picked.title);
    } else {
      picked.stream.getTracks().forEach((track) => track.stop());
    }
  };
  const enterShowingNative = async () => {
    if (!choice || !confirmed()) {
      return;
    }
    const session = await onEnter();
    await session?.showNative(choice.source, choice.title);
  };
  const enterOnly = () => {
    if (confirmed()) {
      void onEnter();
    }
  };

  return (
    <Page aside={<Code code={info.code} />}>
      <main className="frame narrow">
        <h1 className="page-title">{t('Recibir ayuda')}</h1>
        <p className="mt-4 text-lg [overflow-wrap:anywhere]">
          {info.organizationName
            ? rich('Te atiende {who}, de {company}.', {
                who,
                company: <strong>{info.organizationName}</strong>,
              })
            : rich('Te atiende {who}.', { who })}
        </p>

        {isDesktop && (
          <div className="mt-6">
            <SourcePicker value={choice} onChange={setChoice} />
          </div>
        )}

        <div className="mt-6">
          <label className="sure" data-missing={unsure && !sure}>
            <input
              ref={box}
              type="checkbox"
              checked={sure}
              onChange={(event) => setSure(event.target.checked)}
              aria-describedby={boxId}
            />
            {t('He pedido yo esta ayuda y sé quién me atiende.')}
          </label>
          <p id={boxId} className="mt-2 text-sm text-ink-secondary">
            {t(
              'Si te han llamado sin que lo pidieras, cierra esta página. Ningún banco, ni la policía, ni una empresa de informática te llama para entrar en tu equipo.',
            )}
          </p>
          {unsure && !sure && (
            <p role="alert" className="mt-2 text-sm font-medium text-danger">
              {t('Marca la casilla para seguir.')}
            </p>
          )}
        </div>

        <div className="mt-6 flex flex-wrap gap-2">
          {isDesktop && (
            <button
              type="button"
              className="action-primary"
              disabled={entering || !choice}
              onClick={() => void enterShowingNative()}
            >
              <Monitor size={18} aria-hidden />
              {entering ? t('Entrando…') : t('Entrar y compartir')}
            </button>
          )}
          {!isDesktop && device.screen && (
            <button
              type="button"
              className="action-primary"
              disabled={entering}
              onClick={() => void enterShowing(pickScreen)}
            >
              <Monitor size={18} aria-hidden />
              {entering ? t('Entrando…') : t('Entrar y compartir pantalla')}
            </button>
          )}
          {device.camera && (
            <button
              type="button"
              className="action-primary"
              disabled={entering}
              onClick={() => void enterShowing(pickCamera)}
            >
              <Camera size={18} aria-hidden />
              {entering ? t('Entrando…') : t('Entrar y enseñar con la cámara')}
            </button>
          )}
          <button
            type="button"
            className="action-secondary"
            disabled={entering}
            onClick={enterOnly}
          >
            {t('Entrar sin compartir')}
          </button>
        </div>
        {(error ?? trouble) && (
          <p role="alert" className="mt-3 text-danger">
            {error ?? trouble}
          </p>
        )}

        <p className="mt-6 text-sm text-ink-secondary">
          {t(
            'Para usar tu ratón y tu teclado, guardar imágenes o grabar tendrán que pedirte permiso. Puedes retirarlo, o salir, cuando quieras.',
          )}{' '}
          <OutsideLink to="/privacidad#s2">{t('Qué se guarda de la sesión')}</OutsideLink>
        </p>
        {!isDesktop && <Elsewhere device={device} code={info.code} />}
        <p className="mt-8">
          <LanguageChoice />
        </p>
      </main>
    </Page>
  );
}

export function Code({ code }: { code: string }): JSX.Element {
  return (
    <span className="code text-sm">
      {rich('Sesión {code}', { code: <strong className="font-mono">{code}</strong> })}
    </span>
  );
}

/** From a phone, the way to a computer. In a browser, the way to the application. */
function Elsewhere({ device, code }: { device: Device; code: string }) {
  if (device.platform === 'mobile') {
    return (
      <p className="aside-note">
        {rich(
          'Un móvil no puede compartir su pantalla. Para enseñar la de un ordenador, entra desde él en {address} y escribe el código {code}.',
          {
            address: <strong>{window.location.host}</strong>,
            code: <strong className="font-mono">{code}</strong>,
          },
        )}
      </p>
    );
  }
  return (
    <p className="aside-note">
      {rich(
        '¿Tendrán que usar tu ratón y tu teclado? Para eso hace falta la aplicación. {open} o {download}.',
        {
          open: (
            <a className="underline" href={`lume://${code}`}>
              {t('Abrir esta sesión en la aplicación')}
            </a>
          ),
          download: (
            <a className="underline" href={downloadFor()} target="_blank" rel="noreferrer">
              {t('descargarla')}
            </a>
          ),
        },
      )}
    </p>
  );
}

/** The installer for this computer, or the list when it is not clear which. */
export function downloadFor(agent: string = navigator.userAgent): string {
  const direct = `${env.apiUrl.replace(/\/$/, '')}/v1/downloads/desktop`;
  if (agent.includes('Windows')) {
    return `${direct}/windows-x64`;
  }
  // Both kinds of Mac introduce themselves in the same way.
  return agent.includes('Linux') && !agent.includes('Android')
    ? `${direct}/linux-x64`
    : '/#descargas';
}
