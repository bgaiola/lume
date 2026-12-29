import {
  type AuthenticatedUser,
  type CreateSessionResponse,
  type HostTokenResponse,
} from '@lume/protocol';
import { t } from '@lume/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { accountRequest } from '@/lib/account';
import { problemWords } from '@/panel/words';
import { expectRoom } from '@/room/load';
import { useAuthStore } from '@/stores/auth-store';

/**
 * One name, if they want, and in. The code is ready on the other side. The
 * first time it also asks what to call them: customers have to know who it is.
 */
export function NewSession({ autoFocus = false }: { autoFocus?: boolean }): JSX.Element {
  const id = useId();
  const { user, setUser } = useAuthStore();
  const [unnamed] = useState(user?.name === null);
  const [ownName, setOwnName] = useState('');
  const [clientName, setClientName] = useState('');
  const navigate = useNavigate();
  const cache = useQueryClient();
  // Pressing twice, or again after a cut, never makes two sessions.
  const attempt = useRef(crypto.randomUUID());
  useEffect(expectRoom, []);

  const create = useMutation({
    mutationFn: async () => {
      if (unnamed) {
        const body = { name: ownName.trim() };
        setUser(await accountRequest<AuthenticatedUser>('/users/me', { method: 'PATCH', body }));
      }
      return accountRequest<CreateSessionResponse>('/sessions', {
        method: 'POST',
        body: { clientName: clientName.trim() || undefined },
        idempotencyKey: attempt.current,
      });
    },
    onSuccess: async (created) => {
      attempt.current = crypto.randomUUID();
      // Everything needed to go in is already here: no second trip.
      cache.setQueryData<HostTokenResponse>(['sessions', 'entry', created.session.code], created);
      void cache.invalidateQueries({ queryKey: ['sessions', 'list'] });
      await navigate({ to: '/session/$code', params: { code: created.session.code } });
    },
  });

  return (
    <form
      className="new-session"
      onSubmit={(event) => {
        event.preventDefault();
        if (!create.isPending) {
          create.mutate();
        }
      }}
    >
      {unnamed && (
        <>
          <label htmlFor={`${id}-own`} className="text-sm font-semibold">
            {t('Tu nombre, como lo verán tus clientes')}
          </label>
          <input
            id={`${id}-own`}
            className="field mb-3"
            autoFocus={autoFocus}
            autoComplete="name"
            maxLength={120}
            required
            value={ownName}
            onChange={(event) => setOwnName(event.target.value.trimStart())}
          />
        </>
      )}
      <label htmlFor={id} className="text-sm font-semibold">
        {t('¿A quién vas a atender?')}{' '}
        <span className="font-normal text-ink-secondary">{t('(opcional)')}</span>
      </label>
      <div className="new-session-row">
        <input
          id={id}
          className="field"
          autoFocus={autoFocus && !unnamed}
          autoComplete="off"
          maxLength={120}
          placeholder={t('p. ej. María, de administración')}
          value={clientName}
          onChange={(event) => {
            setClientName(event.target.value);
            attempt.current = crypto.randomUUID();
          }}
        />
        <button type="submit" className="action-primary" disabled={create.isPending}>
          <Plus size={18} aria-hidden />
          {create.isPending ? t('Creando…') : t('Nueva sesión')}
        </button>
      </div>
      {create.error && (
        <p role="alert" className="text-sm text-danger">
          {problemWords(create.error)}
        </p>
      )}
    </form>
  );
}
