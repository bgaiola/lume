import { zodResolver } from '@hookform/resolvers/zod';
import {
  desktopNotifyRequestSchema,
  desktopPlatformSchema,
  requestMagicLinkRequestSchema,
  type DesktopNotifyRequest,
  type DesktopNotifyResponse,
  type DesktopPlatform,
  type RequestMagicLinkRequest,
} from '@lume/protocol';
import { useMutation } from '@tanstack/react-query';
import { createRoute } from '@tanstack/react-router';
import { Check, Download } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { Route as RootRoute } from './__root';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LumeMark } from '@/components/ui/lume-mark';
import { ApiClientError, apiRequest } from '@/lib/api';
import { env } from '@/lib/env';

interface PlatformCard {
  platform: DesktopPlatform;
  name: string;
  detail: string;
  /** When true, downloads directly. Otherwise the card shows the waitlist form. */
  available: boolean;
  extension?: string;
}

const PLATFORMS: PlatformCard[] = [
  {
    platform: 'macos-arm64',
    name: 'macOS',
    detail: 'Apple Silicon',
    available: true,
    extension: '.dmg',
  },
  {
    platform: 'windows-x64',
    name: 'Windows',
    detail: 'Windows 10 y 11 · 64 bits',
    available: true,
    extension: '.msi',
  },
  {
    platform: 'linux-x64',
    name: 'Linux',
    detail: 'Debian/Ubuntu X11 · 64 bits',
    available: true,
    extension: '.deb',
  },
  {
    platform: 'macos-intel',
    name: 'macOS',
    detail: 'Procesador Intel',
    available: false,
  },
];

function downloadUrl(platform: DesktopPlatform): string {
  return `${env.apiUrl.replace(/\/$/, '')}/v1/downloads/desktop/${platform}`;
}

function LoginPage() {
  const form = useForm<RequestMagicLinkRequest>({
    resolver: zodResolver(requestMagicLinkRequestSchema),
    defaultValues: { email: '' },
  });

  const requestLink = useMutation({
    mutationFn: (input: RequestMagicLinkRequest) =>
      apiRequest<{ ok: true; emailSent: true }>('/auth/magic-link', {
        method: 'POST',
        body: input,
      }),
  });

  const onSubmit = form.handleSubmit((values) => {
    requestLink.mutate(values);
  });

  const desktop = '__TAURI_INTERNALS__' in window || 'lumeDesktop' in window;
  return (
    <>
      <header className="masthead">
        <div className="frame masthead-inner">
          <a className="wordmark" href={desktop ? '/login' : env.clientPublicUrl}>
            <LumeMark />
            Lume
          </a>
          <a
            className="action-secondary"
            href={desktop ? '/support/index.html' : env.clientPublicUrl}
          >
            Recibir asistencia
          </a>
        </div>
      </header>
      <main className="frame login-layout">
        <section aria-labelledby="login-heading">
          <h1 id="login-heading" className="page-title">
            Panel del técnico
          </h1>
          <p className="mt-4 max-w-md text-lg text-ink-secondary">
            Entra con tu correo para crear sesiones y atender a tus clientes.
          </p>
          {requestLink.isSuccess ? (
            <p role="status" className="mt-8 flex items-center gap-3 border-y border-line py-5">
              <Check size={20} aria-hidden />
              Revisa tu correo. El enlace caduca en 15 min.
            </p>
          ) : (
            <form onSubmit={onSubmit} className="mt-8 grid max-w-md gap-2" noValidate>
              <label htmlFor="email" className="text-sm font-semibold">
                Correo electrónico
              </label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                placeholder="tu@empresa.com"
                {...form.register('email')}
                aria-invalid={Boolean(form.formState.errors.email)}
                aria-describedby={form.formState.errors.email ? 'email-error' : undefined}
              />
              {form.formState.errors.email && (
                <p id="email-error" role="alert" className="text-sm text-danger">
                  Escribe una dirección de correo válida.
                </p>
              )}
              <Button
                type="submit"
                disabled={requestLink.isPending}
                className="mt-2 justify-self-start"
              >
                {requestLink.isPending ? 'Enviando...' : 'Enviar enlace de acceso'}
              </Button>
            </form>
          )}
          {requestLink.error && (
            <p className="mt-3 text-sm text-danger" role="alert">
              {requestLink.error instanceof ApiClientError
                ? requestLink.error.message
                : 'No se ha podido enviar el enlace. Inténtalo de nuevo.'}
            </p>
          )}
        </section>
        <section aria-labelledby="downloads-heading">
          <h2 id="downloads-heading" className="section-title mb-5">
            Aplicación de escritorio
          </h2>
          <div className="divide-y divide-line border-y border-line">
            {PLATFORMS.map((card) => (
              <div
                key={card.platform}
                className="flex flex-wrap items-center justify-between gap-3 py-4"
              >
                <div>
                  <h3 className="font-semibold">{card.name}</h3>
                  <p className="text-sm text-ink-secondary">{card.detail}</p>
                </div>
                {card.available ? (
                  <a
                    href={downloadUrl(card.platform)}
                    download
                    className="action-secondary"
                    aria-label={`Descargar ${card.name} ${card.detail}`}
                  >
                    <Download size={16} aria-hidden />
                    Descargar {card.extension}
                  </a>
                ) : (
                  <NotifyForm platform={card.platform} />
                )}
              </div>
            ))}
          </div>
          <p className="mt-4 text-sm text-ink-secondary">
            Los instaladores actuales no están firmados. El sistema mostrará un aviso la primera vez
            que abras la aplicación.
          </p>
        </section>
      </main>
    </>
  );
}

function NotifyForm({ platform }: { platform: DesktopPlatform }): JSX.Element {
  const [submitted, setSubmitted] = useState(false);
  const form = useForm<DesktopNotifyRequest>({
    resolver: zodResolver(desktopNotifyRequestSchema),
    defaultValues: { email: '', platform: desktopPlatformSchema.parse(platform) },
  });

  const notify = useMutation({
    mutationFn: (input: DesktopNotifyRequest) =>
      apiRequest<DesktopNotifyResponse>('/downloads/notify', {
        method: 'POST',
        body: input,
      }),
    onSuccess: () => setSubmitted(true),
  });

  if (submitted) {
    return (
      <div className="flex items-center gap-2 bg-lime/10 px-3 py-2 text-xs text-lime">
        <Check className="h-3.5 w-3.5" aria-hidden />
        Listo. Te avisamos por correo cuando esté disponible.
      </div>
    );
  }

  return (
    <form
      onSubmit={form.handleSubmit((values) => notify.mutate(values))}
      className="flex min-w-0 max-w-full flex-wrap items-center gap-2"
      noValidate
    >
      <Input
        type="email"
        placeholder="tu@empresa.com"
        autoComplete="email"
        className="w-44 max-w-full"
        aria-label={`Email para avisar sobre ${platform}`}
        {...form.register('email')}
      />
      <button type="submit" disabled={notify.isPending} className="action-secondary">
        {notify.isPending ? '...' : 'Avísame'}
      </button>
      {form.formState.errors.email && (
        <p role="alert" className="w-full text-sm text-danger">
          Escribe un correo válido.
        </p>
      )}
      {notify.error && (
        <p role="alert" className="w-full text-sm text-danger">
          No se ha podido guardar el aviso. Inténtalo de nuevo.
        </p>
      )}
    </form>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/login',
  component: LoginPage,
});
