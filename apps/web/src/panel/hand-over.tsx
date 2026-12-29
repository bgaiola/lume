import {
  type HandOverPeopleResponse,
  type HandOverSessionRequest,
  type Session,
  type SessionDetailResponse,
} from '@lume/protocol';
import { t } from '@lume/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserRoundCheck } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

import { problemWords } from './words';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { accountRequest } from '@/lib/account';

/**
 * Somebody else of the company goes on with an open session. Whoever works
 * alone has nobody to hand it to, and does not see the button.
 */
export function HandOver({
  session,
  children,
  onDone,
}: {
  session: Session;
  /** Anything else that will happen to whoever is handing it over. */
  children?: ReactNode;
  onDone?: (to: string) => void;
}): JSX.Element | null {
  const id = useId();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState<string | null>(null);
  const path = `/sessions/${session.id}/hand-over`;
  const { data } = useQuery({
    queryKey: ['sessions', 'hand-over', session.id, session.hostUserId],
    queryFn: () => accountRequest<HandOverPeopleResponse>(path),
    enabled: session.organizationId !== null,
    staleTime: 60_000,
  });
  const pass = useMutation({
    mutationFn: (userId: string) => {
      const body: HandOverSessionRequest = { userId };
      return accountRequest<SessionDetailResponse>(path, { method: 'POST', body });
    },
    onSuccess: async ({ session: { hostName } }) => {
      setOpen(false);
      onDone?.(hostName);
      await cache.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
  const busy = pass.isPending;
  const others = data?.people ?? [];
  if (others.length === 0) {
    return null;
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          pass.reset();
          setTo(others.length === 1 ? (others[0]?.id ?? null) : null);
          setOpen(next);
        }
      }}
    >
      <DialogTrigger className="action-secondary hand-over" aria-label={t('Pasar a otra persona')}>
        <UserRoundCheck size={17} aria-hidden />
        <span>{t('Pasar a otra persona')}</span>
      </DialogTrigger>
      <DialogContent busy={busy}>
        <DialogTitle>{t('¿Quién sigue con la sesión?')}</DialogTitle>
        <DialogDescription asChild>
          <div className="grid gap-2 text-ink-secondary">
            <p>
              {t(
                'El cliente se queda dentro y verá el nombre de quien le atiende. Los permisos se piden de nuevo.',
              )}
            </p>
            {children}
          </div>
        </DialogDescription>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (to && !busy) {
              pass.mutate(to);
            }
          }}
        >
          <fieldset className="choice" disabled={busy}>
            <legend className="sr-only">{t('Personas de tu equipo')}</legend>
            {others.map(({ id: userId, name, email }) => (
              <label key={userId}>
                <input
                  type="radio"
                  name={id}
                  checked={to === userId}
                  onChange={() => setTo(userId)}
                />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {name}
                  <span className="block text-sm text-ink-secondary">{email}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {pass.error && (
            <p role="alert" className="text-danger">
              {problemWords(pass.error)}
            </p>
          )}
          <DialogFooter>
            <button
              type="button"
              className="action-secondary"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {t('Cancelar')}
            </button>
            <button type="submit" className="action-primary" disabled={!to || busy}>
              {busy ? t('Un momento…') : t('Pasar la sesión')}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
