import {
  secondStepCodeSchema,
  type AuthSession,
  type SecondStepRequest,
  type SignInResponse,
} from '@lume/protocol';
import { language, t } from '@lume/ui';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useId, useState } from 'react';

import { problemWords } from './words';

import { Digits } from '@/components/digits';
import { signIn, takeNext } from '@/lib/account';
import { ApiClientError, apiRequest } from '@/lib/api';

/** What comes after the message: the page they were going to, or one more question. */
export function useEntrance(): {
  enter: (answer: SignInResponse) => void;
  /** Whoever has one still owes the second step. */
  ticket: string | null;
  forget: () => void;
} {
  const router = useRouter();
  const [ticket, setTicket] = useState<string | null>(null);
  return {
    enter: (answer) => {
      if ('secondStep' in answer) {
        setTicket(answer.secondStep);
        return;
      }
      signIn(answer);
      router.history.replace(takeNext());
    },
    ticket,
    forget: () => setTicket(null),
  };
}

export const isSecondStepCode = (written: string): boolean =>
  secondStepCodeSchema.safeParse(written).success;

/** The code of their phone or, when it is lost, one of those they kept. */
export function EnterSecondStep({
  ticket,
  onEnter,
  restart,
}: {
  ticket: string;
  onEnter: (session: AuthSession) => void;
  restart: () => void;
}): JSX.Element {
  const id = useId();
  const [lost, setLost] = useState(false);
  const [code, setCode] = useState('');
  const enter = useMutation({
    mutationFn: (written: string) => {
      const body: SecondStepRequest = { ticket, code: written, language: language() };
      return apiRequest<AuthSession>('/auth/second-step/enter', { method: 'POST', body });
    },
    onSuccess: onEnter,
  });
  const problem = enter.error ? `${id}-wrong` : undefined;
  const write = (next: string) => {
    setCode(next);
    enter.reset();
  };
  return (
    <form
      className="mt-8 grid max-w-md gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (isSecondStepCode(code) && !enter.isPending) {
          enter.mutate(code);
        }
      }}
    >
      <p role="status">
        {lost
          ? t('Escribe uno de los códigos de recuperación que guardaste. Cada uno sirve una vez.')
          : t('Falta un paso. Abre la aplicación de códigos de tu teléfono y busca Lume.')}
      </p>
      <label htmlFor={id} className="mt-2 font-semibold">
        {lost ? t('Código de recuperación') : t('Código de la aplicación')}
      </label>
      {lost ? (
        <input
          key="lost"
          id={id}
          className="field session-code max-w-64"
          autoFocus
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={20}
          placeholder="ABCDE-23456"
          aria-invalid={enter.isError}
          aria-describedby={problem}
          value={code}
          onChange={(event) => write(event.target.value.toUpperCase())}
        />
      ) : (
        <Digits id={id} value={code} onChange={write} onComplete={enter.mutate} problem={problem} />
      )}
      {enter.error && (
        <p id={problem} role="alert" className="text-danger">
          {whatWentWrong(enter.error, lost)}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="submit"
          className="action-primary"
          disabled={enter.isPending || !isSecondStepCode(code)}
        >
          {enter.isPending ? t('Entrando…') : t('Entrar')}
        </button>
        <button
          type="button"
          className="action-secondary"
          onClick={() => {
            setLost(!lost);
            write('');
          }}
        >
          {lost ? t('Usar la aplicación') : t('No tengo el teléfono')}
        </button>
        <button type="button" className="action-secondary" onClick={restart}>
          {t('Empezar otra vez')}
        </button>
      </div>
      {lost && (
        <p className="text-sm text-ink-secondary">
          {t(
            '¿Tampoco los tienes? Pide a quien administra tu empresa que desactive tu verificación en dos pasos.',
          )}
        </p>
      )}
    </form>
  );
}

function whatWentWrong(error: Error, lost: boolean): string {
  switch (error instanceof ApiClientError && error.statusCode) {
    case 401:
      return lost
        ? t('Ese código no es válido, o ya se ha usado.')
        : t('Ese código no es válido. Espera a que cambie y escribe el nuevo.');
    case 410:
      return t('Ha pasado demasiado tiempo. Empieza otra vez.');
    case 429:
      return t('Demasiados códigos equivocados. Espera un rato, o usa uno de recuperación.');
    default:
      return problemWords(error);
  }
}
