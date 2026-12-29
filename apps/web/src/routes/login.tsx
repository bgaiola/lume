import { emailSchema, type RequestMagicLinkRequest, type SignInResponse } from '@lume/protocol';
import { language, LanguageChoice, rich, t, Wordmark } from '@lume/ui';
import { useMutation } from '@tanstack/react-query';
import { createRoute, redirect, useRouterState, useSearch } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';

import { Route as RootRoute } from './__root';

import { Digits } from '@/components/digits';
import { isOurs, rememberNext, renew } from '@/lib/account';
import { ApiClientError, apiRequest } from '@/lib/api';
import { env } from '@/lib/env';
import { EnterSecondStep, useEntrance } from '@/panel/second-step';
import { problemWords } from '@/panel/words';
import { useAuthStore } from '@/stores/auth-store';

function LoginPage(): JSX.Element {
  const { next } = useSearch({ from: Route.id });
  const invited = useRouterState({ select: ({ location }) => location.state.email });
  const [email, setEmail] = useState(invited ?? '');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const { enter, ticket, forget } = useEntrance();

  // The link in the message opens another tab. It goes on to the same place.
  useEffect(() => rememberNext(next), [next]);

  const send = useMutation({
    mutationFn: (address: string) => {
      const body: RequestMagicLinkRequest = { email: address, language: language() };
      return apiRequest('/auth/magic-link', { method: 'POST', body });
    },
    onSuccess: (_, address) => setSentTo(address),
  });
  const startAgain = () => {
    send.reset();
    setSentTo(null);
    forget();
  };

  return (
    <>
      <header className="masthead">
        <div className="frame masthead-inner">
          <a href={env.clientPublicUrl} aria-label={t('Lume, inicio')}>
            <Wordmark />
          </a>
          <a className="action-secondary" href={env.clientPublicUrl}>
            {t('Vengo a recibir ayuda')}
          </a>
        </div>
      </header>
      <main className="frame login">
        <h1 className="page-title">{t('Panel para dar soporte')}</h1>
        {ticket ? (
          <EnterSecondStep ticket={ticket} onEnter={enter} restart={startAgain} />
        ) : sentTo ? (
          <EnterCode
            email={sentTo}
            onEnter={enter}
            sending={send.isPending}
            sendAgain={() => send.mutate(sentTo)}
            changeEmail={startAgain}
          />
        ) : (
          <AskEmail
            email={email}
            onChange={setEmail}
            sending={send.isPending}
            onSend={send.mutate}
            onHaveCode={setSentTo}
          />
        )}
        {send.error && (
          <p role="alert" className="mt-4 max-w-md text-danger">
            {send.error instanceof ApiClientError && send.error.statusCode === 429
              ? t(
                  'Ya has pedido varios mensajes. Usa el último que te llegó, o espera unos minutos.',
                )
              : problemWords(send.error)}
          </p>
        )}
        <p className="mt-12">
          <LanguageChoice />
        </p>
      </main>
    </>
  );
}

function AskEmail({
  email,
  onChange,
  sending,
  onSend,
  onHaveCode,
}: {
  email: string;
  onChange: (email: string) => void;
  sending: boolean;
  onSend: (email: string) => void;
  onHaveCode: (email: string) => void;
}): JSX.Element {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [wrong, setWrong] = useState(false);
  const withAddress = (use: (email: string) => void) => {
    const parsed = emailSchema.safeParse(email);
    setWrong(!parsed.success);
    if (parsed.success) {
      use(parsed.data);
    } else {
      field.current?.focus();
    }
  };
  return (
    <form
      noValidate
      className="mt-8 grid max-w-md gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!sending) {
          withAddress(onSend);
        }
      }}
    >
      <label htmlFor={id} className="font-semibold">
        {t('Tu correo')}
      </label>
      <input
        ref={field}
        id={id}
        type="email"
        className="field"
        autoComplete="email"
        autoFocus
        placeholder={t('nombre@empresa.com')}
        aria-invalid={wrong}
        aria-describedby={wrong ? `${id}-wrong` : `${id}-hint`}
        value={email}
        onChange={(event) => {
          onChange(event.target.value);
          setWrong(false);
        }}
      />
      {wrong ? (
        <p id={`${id}-wrong`} role="alert" className="text-sm text-danger">
          {t('Escribe una dirección de correo válida.')}
        </p>
      ) : (
        <p id={`${id}-hint`} className="text-sm text-ink-secondary">
          {t('Te enviamos un código para entrar. No hay contraseña que recordar.')}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="submit" className="action-primary" disabled={sending}>
          {sending ? t('Enviando…') : t('Enviar código')}
        </button>
        <button
          type="button"
          className="action-secondary"
          disabled={sending}
          onClick={() => withAddress(onHaveCode)}
        >
          {t('Ya tengo un código')}
        </button>
      </div>
    </form>
  );
}

function EnterCode({
  email,
  onEnter,
  sending,
  sendAgain,
  changeEmail,
}: {
  email: string;
  onEnter: (answer: SignInResponse) => void;
  sending: boolean;
  sendAgain: () => void;
  changeEmail: () => void;
}): JSX.Element {
  const id = useId();
  const [code, setCode] = useState('');
  const enter = useMutation({
    mutationFn: (digits: string) =>
      apiRequest<SignInResponse>('/auth/email-code', {
        method: 'POST',
        body: { email, code: digits },
      }),
    onSuccess: onEnter,
  });
  return (
    <form
      className="mt-8 grid max-w-md gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (code.length === 6 && !enter.isPending) {
          enter.mutate(code);
        }
      }}
    >
      <p role="status">
        {rich(
          'Hemos enviado un mensaje a {email}. Escribe aquí su código, o pulsa su enlace. Caducan en 15 minutos.',
          {
            email: <strong className="[overflow-wrap:anywhere]">{email}</strong>,
          },
        )}
      </p>
      <label htmlFor={id} className="mt-2 font-semibold">
        {t('Código de 6 cifras')}
      </label>
      <Digits
        id={id}
        value={code}
        onChange={(digits) => {
          setCode(digits);
          enter.reset();
        }}
        onComplete={enter.mutate}
        problem={enter.error ? `${id}-wrong` : undefined}
      />
      {enter.error && (
        <p id={`${id}-wrong`} role="alert" className="text-danger">
          {enter.error instanceof ApiClientError && enter.error.statusCode === 401
            ? t('Ese código no es válido o ha caducado. Mira el último mensaje, o pide otro.')
            : problemWords(enter.error)}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="submit"
          className="action-primary"
          disabled={enter.isPending || code.length !== 6}
        >
          {enter.isPending ? t('Entrando…') : t('Entrar')}
        </button>
        <button type="button" className="action-secondary" disabled={sending} onClick={sendAgain}>
          {sending ? t('Enviando…') : t('Enviar otro')}
        </button>
        <button type="button" className="action-secondary" onClick={changeEmail}>
          {t('Cambiar el correo')}
        </button>
      </div>
      <p className="text-sm text-ink-secondary">
        {t('¿No llega? Mira en la carpeta de correo no deseado.')}
      </p>
    </form>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/login',
  validateSearch: z.object({ next: z.string().optional().catch(undefined) }),
  beforeLoad: async ({ search }) => {
    // Somebody who comes back finds the panel, not a form.
    if (useAuthStore.getState().isAuthenticated() || (await renew())) {
      throw redirect({ href: isOurs(search.next) ? search.next : '/dashboard' });
    }
  },
  component: LoginPage,
});
