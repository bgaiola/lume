import {
  type RecoveryCodesResponse,
  type SecondStepSetupResponse,
  type SecondStepState,
  type TurnOnSecondStepRequest,
  type WithSecondStepRequest,
} from '@lume/protocol';
import { formatDate, language, saveFile, t } from '@lume/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';

import { Ask } from './ask';
import { Problem } from './problem';
import { isSecondStepCode } from './second-step';
import { problemWords } from './words';

import { Digits } from '@/components/digits';
import { accountRequest } from '@/lib/account';

/** Drawn once in a while, so it comes when it is needed. */
const Drawing = lazy(() => import('qrcode.react').then((all) => ({ default: all.QRCodeSVG })));

const secondStepKey = ['me', 'second-step'];

/** A code from their phone, on top of the one from their mailbox. */
export function SecondStepSettings(): JSX.Element {
  const id = useId();
  const cache = useQueryClient();
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: secondStepKey,
    queryFn: () => accountRequest<SecondStepState>('/auth/second-step'),
  });
  /** Just made. They are not shown again. */
  const [codes, setCodes] = useState<string[] | null>(null);
  const setUp = useMutation({
    mutationFn: () =>
      accountRequest<SecondStepSetupResponse>('/auth/second-step/setup', { method: 'POST' }),
  });
  const refresh = () => cache.invalidateQueries({ queryKey: secondStepKey });
  const keep = async ({ recoveryCodes }: RecoveryCodesResponse) => {
    await refresh();
    setUp.reset();
    setCodes(recoveryCodes);
  };
  const withCode = <T,>(path: string, code: string) => {
    const body: WithSecondStepRequest = { code, language: language() };
    return accountRequest<T>(`/auth/second-step/${path}`, { method: 'POST', body });
  };
  const code = { label: t('Código de la aplicación o de recuperación'), isRight: isSecondStepCode };
  return (
    <section aria-labelledby={id} className="panel-section">
      <h2 id={id} className="section-title">
        {t('Verificación en dos pasos')}
      </h2>
      {error && !data && <Problem error={error} busy={isFetching} retry={refetch} />}
      {data && !data.since && (
        <>
          <p className="mt-2 max-w-2xl text-ink-secondary">
            {t(
              'Para entrar, Lume te pedirá también el código de una aplicación de tu teléfono. Quien consiga abrir tu correo no podrá abrir tu cuenta.',
            )}
          </p>
          {setUp.data ? (
            <TurnOn setup={setUp.data} onDone={keep} cancel={setUp.reset} />
          ) : (
            <button
              type="button"
              className="action-secondary mt-5"
              disabled={setUp.isPending}
              onClick={() => setUp.mutate()}
            >
              {t('Activar')}
            </button>
          )}
          {setUp.error && (
            <p role="alert" className="mt-2 text-sm text-danger">
              {problemWords(setUp.error)}
            </p>
          )}
        </>
      )}
      {data?.since && (
        <>
          <p className="mt-2 max-w-2xl text-ink-secondary">
            {t('Activada desde el {when}. Códigos de recuperación sin usar: {count}.', {
              when: formatDate(data.since),
              count: data.recoveryCodesLeft,
            })}
          </p>
          {codes && <RecoveryCodes codes={codes} done={() => setCodes(null)} />}
          <div className="mt-5 flex flex-wrap gap-2">
            <Ask
              label={t('Crear códigos nuevos')}
              title={t('¿Crear otros códigos de recuperación?')}
              confirm={t('Crear')}
              asks={code}
              run={async (written) =>
                keep(await withCode<RecoveryCodesResponse>('recovery-codes', written))
              }
            >
              <p>{t('Los que tengas guardados dejarán de servir.')}</p>
            </Ask>
            <Ask
              className="action-stop"
              label={t('Desactivar')}
              title={t('¿Desactivar la verificación en dos pasos?')}
              confirm={t('Desactivar')}
              asks={code}
              run={async (written) => {
                await withCode('off', written);
                setCodes(null);
                await refresh();
              }}
            >
              <p>{t('Para entrar bastará con el código que te enviamos por correo.')}</p>
            </Ask>
          </div>
        </>
      )}
    </section>
  );
}

function TurnOn({
  setup,
  onDone,
  cancel,
}: {
  setup: SecondStepSetupResponse;
  onDone: (answer: RecoveryCodesResponse) => Promise<void>;
  cancel: () => void;
}): JSX.Element {
  const id = useId();
  const [code, setCode] = useState('');
  const turnOn = useMutation({
    mutationFn: (digits: string) => {
      const { secret } = setup;
      const body: TurnOnSecondStepRequest = { secret, code: digits, language: language() };
      return accountRequest<RecoveryCodesResponse>('/auth/second-step', { method: 'POST', body });
    },
    onSuccess: onDone,
  });
  const problem = turnOn.error ? `${id}-wrong` : undefined;
  return (
    <form
      className="mt-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (code.length === 6 && !turnOn.isPending) {
          turnOn.mutate(code);
        }
      }}
    >
      <ol className="steps">
        <li>
          <p>
            {t(
              'Abre en tu teléfono una aplicación de códigos. Sirve la de Contraseñas del iPhone, Google Authenticator o Microsoft Authenticator.',
            )}
          </p>
        </li>
        <li>
          <p>{t('Añade una cuenta y apunta con la cámara a este dibujo.')}</p>
          <div className="steps-drawing">
            <Suspense>
              <Drawing
                value={setup.uri}
                size={184}
                marginSize={2}
                role="img"
                aria-label={t('Código QR para la aplicación')}
              />
            </Suspense>
          </div>
          <p className="text-sm text-ink-secondary">{t('Si no puedes, escribe esta clave:')}</p>
          <p>
            <code className="steps-key">{setup.secret.match(/.{4}/g)?.join(' ')}</code>
          </p>
          <a href={setup.uri} className="text-link steps-here">
            {t('Estoy en el teléfono: abrir la aplicación')}
          </a>
        </li>
        <li>
          <label htmlFor={id}>{t('Escribe las 6 cifras que enseña para Lume.')}</label>
          <Digits
            id={id}
            value={code}
            onChange={(digits) => {
              setCode(digits);
              turnOn.reset();
            }}
            onComplete={turnOn.mutate}
            problem={problem}
          />
          {turnOn.error && (
            <p id={problem} role="alert" className="text-danger">
              {problemWords(turnOn.error)}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className="action-primary"
              disabled={turnOn.isPending || code.length !== 6}
            >
              {turnOn.isPending ? t('Un momento…') : t('Activar')}
            </button>
            <button type="button" className="action-secondary" onClick={cancel}>
              {t('Cancelar')}
            </button>
          </div>
        </li>
      </ol>
    </form>
  );
}

function RecoveryCodes({ codes, done }: { codes: string[]; done: () => void }): JSX.Element {
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');
  // What had the focus has gone, and this is what comes next.
  useEffect(() => {
    title.current?.focus();
  }, [codes]);
  return (
    <div role="group" aria-labelledby={id} className="secret">
      <h3 ref={title} id={id} tabIndex={-1} className="font-semibold">
        {t('Guarda tus códigos de recuperación')}
      </h3>
      <p>
        {t(
          'Si pierdes el teléfono, entrarás con uno de ellos. Cada uno sirve una vez, y no se vuelven a enseñar.',
        )}
      </p>
      <ul className="recovery-codes">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="action-primary"
          onClick={() =>
            saveFile(new Blob([`Lume\n\n${text}\n`]), t('lume-codigos-de-recuperacion.txt'))
          }
        >
          {t('Descargar')}
        </button>
        <button
          type="button"
          className="action-secondary"
          onClick={() => {
            navigator.clipboard.writeText(text).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          {copied ? t('Copiados') : t('Copiar')}
        </button>
        <button type="button" className="action-secondary" onClick={done}>
          {t('Ya los he guardado')}
        </button>
      </div>
    </div>
  );
}
