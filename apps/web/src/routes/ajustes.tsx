import {
  type ApiKey,
  type AuthenticatedUser,
  type CreateApiKeyResponse,
  type LoginDevice,
  type LoginDevicesResponse,
} from '@lume/protocol';
import { formatDate, LanguageChoice, t } from '@lume/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createRoute } from '@tanstack/react-router';
import { useId, useState } from 'react';

import { Route as RootRoute } from './__root';

import { AppShell } from '@/components/layout/app-shell';
import { accountRequest, requireAccount, signOut } from '@/lib/account';
import { Ask } from '@/panel/ask';
import { DownloadData } from '@/panel/download-data';
import { Problem } from '@/panel/problem';
import { SecondStepSettings } from '@/panel/second-step-settings';
import { apiKeysKey, useApiKeys, useMembers } from '@/panel/team';
import { useCompany } from '@/panel/use-company';
import { personWords, problemWords } from '@/panel/words';
import { useAuthStore } from '@/stores/auth-store';

function SettingsPage(): JSX.Element {
  const user = useAuthStore((state) => state.user);
  return (
    <AppShell>
      <h1 className="page-title">{t('Ajustes')}</h1>
      {user && (
        <>
          <Name user={user} />
          <p className="mt-6">
            <LanguageChoice />
          </p>
          <Devices />
          <SecondStepSettings />
          {(user.role === 'OWNER' || user.role === 'ADMIN') && <Keys />}
          <Data user={user} />
        </>
      )}
    </AppShell>
  );
}

function Name({ user }: { user: AuthenticatedUser }): JSX.Element {
  const id = useId();
  const setUser = useAuthStore((state) => state.setUser);
  const [name, setName] = useState(user.name ?? '');
  const save = useMutation({
    mutationFn: () =>
      accountRequest<AuthenticatedUser>('/users/me', {
        method: 'PATCH',
        body: { name: name.trim() },
      }),
    onSuccess: setUser,
  });
  const changed = name.trim() !== '' && name.trim() !== user.name;
  return (
    <section className="panel-section">
      <label htmlFor={id} className="section-title">
        {t('Tu nombre')}
      </label>
      <p id={`${id}-hint`} className="mt-2 text-ink-secondary">
        {t('Así te ven tus clientes antes de dejarte entrar. Tu correo, {email}, no lo ven.', {
          email: user.email,
        })}
      </p>
      <form
        className="one-field"
        onSubmit={(event) => {
          event.preventDefault();
          if (changed && !save.isPending) {
            save.mutate();
          }
        }}
      >
        <input
          id={id}
          className="field"
          autoComplete="name"
          maxLength={120}
          aria-describedby={`${id}-hint`}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" className="action-secondary" disabled={!changed || save.isPending}>
          {t('Guardar')}
        </button>
      </form>
      <p role="status" className="mt-2 text-sm">
        {save.isSuccess && !changed && t('Guardado.')}
      </p>
      {save.error && (
        <p role="alert" className="text-sm text-danger">
          {problemWords(save.error)}
        </p>
      )}
    </section>
  );
}

const devicesKey = ['me', 'devices'];

/** Where this account is open. A lost laptop is closed from here. */
function Devices(): JSX.Element {
  const id = useId();
  const cache = useQueryClient();
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: devicesKey,
    queryFn: () => accountRequest<LoginDevicesResponse>('/auth/devices'),
  });
  const closeOthers = useMutation({
    mutationFn: () => accountRequest('/auth/devices', { method: 'DELETE' }),
    onSettled: () => cache.invalidateQueries({ queryKey: devicesKey }),
  });
  return (
    <section aria-labelledby={id} className="panel-section">
      <h2 id={id} className="section-title">
        {t('Dónde tienes la cuenta abierta')}
      </h2>
      {error && !data && <Problem error={error} busy={isFetching} retry={refetch} />}
      {data && (
        <ul className="rows">
          {data.devices.map((device) => (
            <Device key={device.id} device={device} />
          ))}
        </ul>
      )}
      {data && data.devices.length > 1 && (
        <button
          type="button"
          className="action-secondary mt-4"
          disabled={closeOthers.isPending}
          onClick={() => closeOthers.mutate()}
        >
          {t('Cerrar en todos los demás')}
        </button>
      )}
      {closeOthers.error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {problemWords(closeOthers.error)}
        </p>
      )}
    </section>
  );
}

function Device({ device }: { device: LoginDevice }): JSX.Element {
  const cache = useQueryClient();
  const name = device.description || t('Dispositivo desconocido');
  const close = useMutation({
    mutationFn: () => accountRequest(`/auth/devices/${device.id}`, { method: 'DELETE' }),
    onSettled: () => cache.invalidateQueries({ queryKey: devicesKey }),
  });
  return (
    <li className="person-row">
      <div>
        <p className="font-semibold">{name}</p>
        <p className="text-sm text-ink-secondary">
          {device.current
            ? t('Es el que estás usando')
            : t('Última vez: {when}', { when: formatDate(device.lastUsedAt) })}
        </p>
      </div>
      {!device.current && (
        <button
          type="button"
          className="action-secondary"
          aria-label={t('Cerrar en {device}', { device: name })}
          disabled={close.isPending}
          onClick={() => close.mutate()}
        >
          {t('Cerrar')}
        </button>
      )}
    </li>
  );
}

/** What another program needs to open sessions for this company. */
function Keys(): JSX.Element {
  const id = useId();
  const cache = useQueryClient();
  const [name, setName] = useState('');
  const { data, error, isFetching, refetch } = useApiKeys();
  const team = useMembers().data?.members;
  const managers = team?.filter(({ role }) => role !== 'TECHNICIAN').map((member) => member.id);
  const create = useMutation({
    mutationFn: () =>
      accountRequest<CreateApiKeyResponse>('/organizations/me/api-keys', {
        method: 'POST',
        body: { name: name.trim() },
      }),
    onSuccess: () => {
      setName('');
      void cache.invalidateQueries({ queryKey: apiKeysKey });
    },
  });
  return (
    <section aria-labelledby={id} className="panel-section">
      <h2 id={id} className="section-title">
        {t('Conectar otros programas')}
      </h2>
      <p className="mt-2 max-w-2xl text-ink-secondary">
        {t(
          'Con una clave, vuestro programa de gestión puede abrir sesiones desde una incidencia y guardar cómo quedaron. Usa una para cada programa.',
        )}
      </p>
      {error && !data && <Problem error={error} busy={isFetching} retry={refetch} />}
      {data && data.apiKeys.length > 0 && (
        <ul className="rows mt-5">
          {data.apiKeys.map((key) => (
            <Key
              key={key.id}
              apiKey={key}
              forgotten={managers !== undefined && !managers.includes(key.createdById ?? '')}
            />
          ))}
        </ul>
      )}
      <form
        className="one-field"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && !create.isPending) {
            create.mutate();
          }
        }}
      >
        <input
          className="field"
          aria-label={t('Nombre del programa')}
          placeholder={t('Nombre del programa')}
          maxLength={60}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button
          type="submit"
          className="action-secondary"
          disabled={!name.trim() || create.isPending}
        >
          {t('Crear clave')}
        </button>
      </form>
      {create.error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {problemWords(create.error)}
        </p>
      )}
      {create.data && <Secret secret={create.data.secret} name={create.data.apiKey.name} />}
    </section>
  );
}

function Secret({ secret, name }: { secret: string; name: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  return (
    <div role="status" className="secret">
      <p className="font-semibold">{t('Clave para {name}', { name })}</p>
      <p>
        {t(
          'Cópiala ahora: no se vuelve a enseñar. Quien la tenga puede abrir sesiones en nombre de la empresa.',
        )}
      </p>
      <code>{secret}</code>
      <button
        type="button"
        className="action-primary justify-self-start"
        onClick={() => {
          navigator.clipboard.writeText(secret).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? t('Copiada') : t('Copiar')}
      </button>
    </div>
  );
}

function Key({
  apiKey,
  forgotten,
}: {
  apiKey: ApiKey;
  /** Whoever made it no longer runs the company, and may still know it. */
  forgotten: boolean;
}): JSX.Element {
  const cache = useQueryClient();
  return (
    <li className="person-row">
      <div className="min-w-0">
        <p className="font-semibold [overflow-wrap:anywhere]">{apiKey.name}</p>
        <p className="text-sm text-ink-secondary">
          <code>{apiKey.prefix}…</code> ·{' '}
          {t('La creó {name}', { name: personWords(apiKey.createdBy) })} ·{' '}
          {apiKey.lastUsedAt
            ? t('Última vez: {when}', { when: formatDate(apiKey.lastUsedAt) })
            : t('Sin usar')}
        </p>
        {forgotten && (
          <p className="mt-1 text-sm font-semibold">
            {t(
              'Quien la creó ya no administra la empresa. Si puede conocer la clave, elimínala y crea otra.',
            )}
          </p>
        )}
      </div>
      <Ask
        label={t('Eliminar')}
        title={t('¿Eliminar la clave de {name}?', { name: apiKey.name })}
        confirm={t('Eliminar')}
        run={async () => {
          await accountRequest(`/organizations/me/api-keys/${apiKey.id}`, { method: 'DELETE' });
          await cache.invalidateQueries({ queryKey: apiKeysKey });
        }}
      >
        <p>{t('Ese programa dejará de poder abrir sesiones ahora mismo.')}</p>
      </Ask>
    </li>
  );
}

function Data({ user }: { user: AuthenticatedUser }): JSX.Element {
  const id = useId();
  const { company } = useCompany();
  return (
    <section aria-labelledby={id} className="panel-section">
      <h2 id={id} className="section-title">
        {t('Tus datos')}
      </h2>
      <p className="mt-2 max-w-2xl text-ink-secondary">
        {t(
          'Lume guarda tu cuenta y el registro de tus sesiones. Lo que se ve, se escribe o se envía en una sesión va cifrado entre los dos equipos, y Lume no lo guarda.',
        )}
      </p>
      <div className="mt-5 flex flex-wrap gap-2">
        <DownloadData path="/users/me/export" fileName="lume" label={t('Descargar mis datos')} />
        <Ask
          className="action-stop"
          label={t('Eliminar mi cuenta')}
          title={t('¿Eliminar tu cuenta?')}
          confirm={t('Eliminar para siempre')}
          run={async () => {
            await accountRequest('/users/me', { method: 'DELETE' });
            // Which leads to the page where one signs in.
            await signOut();
          }}
        >
          <p>{t('Se borran tu nombre, tu correo y tus sesiones. No se puede recuperar.')}</p>
          {user.organizationId && (
            <p>
              {t('Lo que has atendido para {company} se queda en su historial, sin tu nombre.', {
                company: company?.name ?? t('tu empresa'),
              })}
            </p>
          )}
        </Ask>
      </div>
    </section>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/ajustes',
  beforeLoad: requireAccount,
  component: SettingsPage,
});
