import {
  createInvitationRequestSchema,
  type AuthenticatedUser,
  type CreateInvitationRequest,
  type Invitation,
  type InvitationsResponse,
  type Member,
  type OrganizationRole,
  type ResetSecondStepRequest,
} from '@lume/protocol';
import { formatDate, language, rich, t } from '@lume/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createRoute } from '@tanstack/react-router';
import { useId, useState } from 'react';

import { Route as RootRoute } from './__root';

import { AppShell } from '@/components/layout/app-shell';
import { accountRequest, refreshMe, requireAccount } from '@/lib/account';
import { Ask } from '@/panel/ask';
import { DownloadData } from '@/panel/download-data';
import { Problem } from '@/panel/problem';
import { membersKey, useApiKeys, useMembers } from '@/panel/team';
import { useCompany } from '@/panel/use-company';
import { problemWords, roles } from '@/panel/words';
import { useAuthStore } from '@/stores/auth-store';

function TeamPage(): JSX.Element {
  const user = useAuthStore((state) => state.user);
  return (
    <AppShell>
      {!user?.organizationId ? (
        <CreateCompany />
      ) : (
        <Company user={user} manages={user.role !== 'TECHNICIAN'} />
      )}
    </AppShell>
  );
}

function CreateCompany(): JSX.Element {
  const id = useId();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: async () => {
      await accountRequest('/organizations', { method: 'POST', body: { name: name.trim() } });
      await refreshMe();
    },
  });
  return (
    <>
      <h1 className="page-title">{t('Tu equipo')}</h1>
      <p className="mt-3 max-w-xl text-ink-secondary">
        {t(
          'Con una empresa puedes invitar a más personas y compartir el historial. Tus clientes verán su nombre cuando les atiendas.',
        )}
      </p>
      <p className="mt-3 max-w-xl text-ink-secondary">
        {t('Si tu empresa ya usa Lume, no crees otra: pide que te inviten.')}
      </p>
      <form
        className="mt-8 grid max-w-md gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && !create.isPending) {
            create.mutate();
          }
        }}
      >
        <label htmlFor={id} className="font-semibold">
          {t('Nombre de la empresa')}
        </label>
        <input
          id={id}
          className="field"
          autoComplete="organization"
          maxLength={120}
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button
          type="submit"
          className="action-primary justify-self-start"
          disabled={create.isPending}
        >
          {create.isPending ? t('Creando…') : t('Crear empresa')}
        </button>
        {create.error && (
          <p role="alert" className="text-danger">
            {problemWords(create.error)}
          </p>
        )}
      </form>
    </>
  );
}

function Company({ user, manages }: { user: AuthenticatedUser; manages: boolean }): JSX.Element {
  const { company, error, isFetching, refetch } = useCompany();
  if (!company) {
    return error ? (
      <Problem error={error} busy={isFetching} retry={refetch} />
    ) : (
      <p role="status">{t('Cargando el equipo…')}</p>
    );
  }
  return (
    <>
      <h1 className="page-title">{company.name}</h1>
      {manages ? (
        <>
          <People me={user} />
          <Invitations />
          <Rename key={company.name} name={company.name} />
          <CompanyData />
        </>
      ) : (
        <>
          <p className="mt-3 max-w-xl text-ink-secondary">
            {t(
              'Compartes el historial con el resto del equipo. Las personas las gestiona quien administra la empresa.',
            )}
          </p>
          <div className="mt-8">
            <Leave me={user} name={company.name} />
          </div>
        </>
      )}
    </>
  );
}

function People({ me }: { me: AuthenticatedUser }): JSX.Element {
  const id = useId();
  const { company } = useCompany();
  const { data, error, isFetching, refetch } = useMembers();
  const members = data?.members;
  return (
    <section aria-labelledby={id} className="panel-section">
      <h2 id={id} className="section-title">
        {t('Personas')}
      </h2>
      {error && !members && <Problem error={error} busy={isFetching} retry={refetch} />}
      {members && (
        <ul className="rows">
          {members.map((member) => (
            <Person
              key={member.id}
              member={member}
              me={me}
              company={company?.name ?? ''}
              alone={members.length === 1}
            />
          ))}
        </ul>
      )}
      <details className="mt-4">
        <summary className="text-link min-h-11 cursor-pointer text-sm">
          {t('Qué permite cada función')}
        </summary>
        <dl className="detail-facts mt-2">
          {Object.values(roles).map(({ name, detail }) => (
            <div key={name()}>
              <dt>{name()}</dt>
              <dd>{detail()}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}

function Person({
  member,
  me,
  company,
  alone,
}: {
  member: Member;
  me: AuthenticatedUser;
  company: string;
  alone: boolean;
}): JSX.Element {
  const cache = useQueryClient();
  const isMe = member.id === me.id;
  const name = member.name ?? member.email;
  // Whoever is not a holder cannot touch one, nor make one.
  const fixed = me.role !== 'OWNER' && member.role === 'OWNER';
  const setRole = useMutation({
    mutationFn: async (role: OrganizationRole) => {
      await accountRequest(`/organizations/me/members/${member.id}`, {
        method: 'PATCH',
        body: { role },
      });
      if (isMe) {
        await refreshMe();
      }
    },
    onSettled: () => cache.invalidateQueries({ queryKey: membersKey }),
  });
  return (
    <li className="person-row">
      <div className="min-w-0">
        <p className="font-semibold [overflow-wrap:anywhere]">
          {name} {isMe && <span className="font-normal text-ink-secondary">{t('(tú)')}</span>}
        </p>
        <p className="text-sm text-ink-secondary [overflow-wrap:anywhere]">
          {member.name ? `${member.email} · ` : ''}
          {member.lastSeenAt
            ? t('Última vez: {when}', { when: formatDate(member.lastSeenAt) })
            : t('Todavía no ha entrado')}
        </p>
        {member.secondStep && (
          <p className="flex flex-wrap items-center gap-x-3 text-sm text-ink-secondary">
            {t('Usa la verificación en dos pasos.')}
            {!isMe && !fixed && (
              <Ask
                className="text-link min-h-11"
                label={t('Ha perdido el teléfono')}
                title={t('¿Desactivar la verificación en dos pasos de {name}?', { name })}
                confirm={t('Desactivar')}
                run={async () => {
                  const body: ResetSecondStepRequest = { language: language() };
                  await accountRequest(`/organizations/me/members/${member.id}/second-step/off`, {
                    method: 'POST',
                    body,
                  });
                  await cache.invalidateQueries({ queryKey: membersKey });
                }}
              >
                <p>
                  {t(
                    'Podrá entrar con el código del correo, y le avisaremos de que lo has hecho tú.',
                  )}
                </p>
                <p>
                  {t(
                    'Compruébalo antes de viva voz. Alguien que quisiera entrar en su cuenta pediría lo mismo.',
                  )}
                </p>
              </Ask>
            )}
          </p>
        )}
        {setRole.error && (
          <p role="alert" className="mt-1 text-sm text-danger">
            {problemWords(setRole.error)}
          </p>
        )}
      </div>
      <select
        className="field"
        aria-label={t('Función de {name}', { name })}
        value={setRole.isPending ? setRole.variables : member.role}
        disabled={fixed || setRole.isPending}
        onChange={(event) => setRole.mutate(event.target.value as OrganizationRole)}
      >
        {(Object.keys(roles) as OrganizationRole[])
          .filter((role) => role !== 'OWNER' || me.role === 'OWNER' || member.role === 'OWNER')
          .map((role) => (
            <option key={role} value={role}>
              {roles[role].name()}
            </option>
          ))}
      </select>
      {isMe ? (
        <Leave me={me} name={company} alone={alone} />
      ) : (
        !fixed && (
          <Ask
            label={t('Quitar')}
            title={t('¿Quitar a {name} del equipo?', { name })}
            confirm={t('Quitar')}
            run={async () => {
              await accountRequest(`/organizations/me/members/${member.id}`, { method: 'DELETE' });
              await cache.invalidateQueries({ queryKey: membersKey });
            }}
          >
            <p>
              {t(
                'Dejará de tener acceso ahora mismo, y se cerrarán las sesiones que tenga abiertas. Lo que ha atendido se queda en el historial de la empresa.',
              )}
            </p>
            <KeysLeft by={member.id} />
          </Ask>
        )
      )}
    </li>
  );
}

/** A key goes on working without whoever made it, and they may have kept it. */
function KeysLeft({ by }: { by: string }): JSX.Element | null {
  const theirs = useApiKeys().data?.apiKeys.filter(({ createdById }) => createdById === by) ?? [];
  if (theirs.length === 0) {
    return null;
  }
  return (
    <p className="text-ink">
      {t(
        'Creó claves para otros programas, y seguirán funcionando: {names}. Si puede conocerlas, elimínalas en Ajustes y crea otras.',
        { names: theirs.map(({ name }) => name).join(', ') },
      )}
    </p>
  );
}

function Leave({
  me,
  name,
  alone = false,
}: {
  me: AuthenticatedUser;
  name: string;
  alone?: boolean;
}): JSX.Element {
  return (
    <Ask
      label={alone ? t('Deshacer la empresa') : t('Salir de la empresa')}
      title={alone ? t('¿Deshacer {name}?', { name }) : t('¿Salir de {name}?', { name })}
      confirm={alone ? t('Deshacer') : t('Salir')}
      run={async () => {
        await accountRequest(alone ? '/organizations/me' : `/organizations/me/members/${me.id}`, {
          method: 'DELETE',
        });
        await refreshMe();
      }}
    >
      <p>
        {alone
          ? t(
              'Eres la única persona. Conservas tu cuenta y tus sesiones, y podrás aceptar la invitación de otra empresa.',
            )
          : t(
              'Conservas tu cuenta, pero lo que has atendido se queda en el historial de la empresa. Para volver, tendrán que invitarte.',
            )}
      </p>
    </Ask>
  );
}

const invitationsKey = ['company', 'invitations'];

function Invitations(): JSX.Element {
  const id = useId();
  const cache = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<CreateInvitationRequest['role']>('TECHNICIAN');
  const [wrong, setWrong] = useState(false);
  const { data } = useQuery({
    queryKey: invitationsKey,
    queryFn: () => accountRequest<InvitationsResponse>('/organizations/me/invitations'),
  });
  const invite = useMutation({
    mutationFn: (body: CreateInvitationRequest) =>
      accountRequest<Invitation>('/organizations/me/invitations', { method: 'POST', body }),
    onSuccess: () => {
      setEmail('');
      void cache.invalidateQueries({ queryKey: invitationsKey });
    },
  });
  return (
    <section aria-labelledby={id} className="panel-section">
      <h2 id={id} className="section-title">
        {t('Invitar')}
      </h2>
      <form
        className="invite"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = createInvitationRequestSchema.safeParse({
            email,
            role,
            language: language(),
          });
          setWrong(!parsed.success);
          if (parsed.success && !invite.isPending) {
            invite.mutate(parsed.data);
          }
        }}
      >
        <input
          type="email"
          className="field"
          aria-label={t('Correo de la persona')}
          aria-invalid={wrong}
          aria-describedby={wrong ? `${id}-wrong` : undefined}
          placeholder={t('nombre@empresa.com')}
          autoComplete="off"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setWrong(false);
          }}
        />
        <select
          className="field"
          aria-label={t('Función')}
          value={role}
          onChange={(event) => setRole(event.target.value as CreateInvitationRequest['role'])}
        >
          <option value="TECHNICIAN">{roles.TECHNICIAN.name()}</option>
          <option value="ADMIN">{roles.ADMIN.name()}</option>
        </select>
        <button type="submit" className="action-primary" disabled={invite.isPending}>
          {invite.isPending ? t('Enviando…') : t('Enviar invitación')}
        </button>
      </form>
      {wrong && (
        <p id={`${id}-wrong`} role="alert" className="mt-2 text-sm text-danger">
          {t('Escribe una dirección de correo válida.')}
        </p>
      )}
      {invite.error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {problemWords(invite.error)}
        </p>
      )}
      <p role="status" className="mt-2 text-sm">
        {invite.data && t('Invitación enviada a {email}.', { email: invite.data.email })}
      </p>
      {data && data.invitations.length > 0 && (
        <>
          <h3 className="mb-3 mt-6 font-semibold">{t('Sin responder')}</h3>
          <ul className="rows">
            {data.invitations.map((invitation) => (
              <Waiting key={invitation.id} invitation={invitation} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Waiting({ invitation }: { invitation: Invitation }): JSX.Element {
  const cache = useQueryClient();
  const withdraw = useMutation({
    mutationFn: () =>
      accountRequest(`/organizations/me/invitations/${invitation.id}`, { method: 'DELETE' }),
    onSettled: () => cache.invalidateQueries({ queryKey: invitationsKey }),
  });
  return (
    <li className="person-row">
      <div className="min-w-0">
        <p className="[overflow-wrap:anywhere]">{invitation.email}</p>
        <p className="text-sm text-ink-secondary">
          {t('Caduca el {when}', { when: formatDate(invitation.expiresAt) })}
        </p>
        {withdraw.error && (
          <p role="alert" className="text-sm text-danger">
            {problemWords(withdraw.error)}
          </p>
        )}
      </div>
      <span className="text-sm">{roles[invitation.role].name()}</span>
      <button
        type="button"
        className="action-secondary"
        aria-label={t('Retirar la invitación de {email}', { email: invitation.email })}
        disabled={withdraw.isPending}
        onClick={() => withdraw.mutate()}
      >
        {t('Retirar')}
      </button>
    </li>
  );
}

function Rename({ name }: { name: string }): JSX.Element {
  const id = useId();
  const cache = useQueryClient();
  const [text, setText] = useState(name);
  const save = useMutation({
    mutationFn: () =>
      accountRequest('/organizations/me', { method: 'PATCH', body: { name: text.trim() } }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['company'] }),
  });
  const changed = text.trim() !== '' && text.trim() !== name;
  return (
    <section aria-labelledby={id} className="panel-section">
      <h2 id={id} className="section-title">
        {t('Nombre de la empresa')}
      </h2>
      <p className="mt-2 text-ink-secondary">
        {rich('Tus clientes leen «Te atiende {who}, de {company}».', {
          who: t('tu nombre'),
          company: <strong>{text.trim() || name}</strong>,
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
          className="field"
          aria-labelledby={id}
          maxLength={120}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="action-secondary" disabled={!changed || save.isPending}>
          {t('Guardar')}
        </button>
      </form>
      {save.error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {problemWords(save.error)}
        </p>
      )}
    </section>
  );
}

/** Nobody has to stay because their history is here. */
function CompanyData(): JSX.Element {
  const id = useId();
  return (
    <section aria-labelledby={id} className="panel-section">
      <h2 id={id} className="section-title">
        {t('Datos de la empresa')}
      </h2>
      <p className="mb-5 mt-2 max-w-2xl text-ink-secondary">
        {t(
          'El equipo, las invitaciones, las claves y todas las sesiones con sus permisos, notas y valoraciones. En un archivo JSON, que otros programas pueden leer.',
        )}
      </p>
      <DownloadData
        path="/organizations/me/export"
        fileName="lume-empresa"
        label={t('Descargar los datos de la empresa')}
      />
    </section>
  );
}

export const Route = createRoute({
  getParentRoute: () => RootRoute,
  path: '/equipo',
  beforeLoad: requireAccount,
  component: TeamPage,
});
