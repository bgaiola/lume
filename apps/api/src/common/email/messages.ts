import { type Language } from '@lume/protocol';

/** What a message says, once. Both of its versions are written from here. */
export interface Message {
  subject: string;
  title: string;
  paragraphs: string[];
  /** Something to copy by hand, shown large. */
  code?: string;
  button: { label: string; url: string };
  /** Small print. */
  note: string;
}

type Written<Facts> = Readonly<Record<Language, (facts: Facts) => Message>>;

export interface AccessFacts {
  url: string;
  code: string;
  minutes: number;
}

export const accessMessage: Written<AccessFacts> = {
  es: ({ url, code, minutes }) => ({
    subject: 'Tu código y enlace de acceso a Lume',
    title: 'Entra en Lume',
    paragraphs: [
      `Tu código de acceso es ${code}. Escríbelo en Lume o pulsa el botón para entrar.`,
      `El código y el botón caducan en ${minutes} minutos, y solo puedes usar uno de los dos.`,
    ],
    code,
    button: { label: 'Entrar en Lume', url },
    note: 'Si no has pedido este correo, no tienes que hacer nada: nadie puede entrar sin él.',
  }),
  pt: ({ url, code, minutes }) => ({
    subject: 'Seu código e link de acesso ao Lume',
    title: 'Entre no Lume',
    paragraphs: [
      `Seu código de acesso é ${code}. Digite-o no Lume ou clique no botão para entrar.`,
      `O código e o botão expiram em ${minutes} minutos, e você só pode usar um dos dois.`,
    ],
    code,
    button: { label: 'Entrar no Lume', url },
    note: 'Se você não pediu este e-mail, não precisa fazer nada: ninguém pode entrar sem ele.',
  }),
  en: ({ url, code, minutes }) => ({
    subject: 'Your code and link to sign in to Lume',
    title: 'Sign in to Lume',
    paragraphs: [
      `Your access code is ${code}. Type it in Lume or press the button to sign in.`,
      `The code and the button expire in ${minutes} minutes, and you can only use one of them.`,
    ],
    code,
    button: { label: 'Sign in to Lume', url },
    note: 'If you did not ask for this message, there is nothing to do: nobody can sign in without it.',
  }),
};

export interface InvitationFacts {
  url: string;
  company: string;
  inviter: string;
  days: number;
}

export const invitationMessage: Written<InvitationFacts> = {
  es: ({ url, company, inviter, days }) => ({
    subject: `${company} te invita a su equipo en Lume`,
    title: `Únete al equipo de ${company}`,
    paragraphs: [
      `${inviter} te invita a atender con Lume a los clientes de ${company}. Podrás ver su pantalla y ayudarles a distancia, siempre con su permiso.`,
      `Entra con esta misma dirección de correo. La invitación caduca en ${days} días.`,
    ],
    button: { label: 'Ver la invitación', url },
    note: 'Si no conoces a quien te invita, puedes ignorar este correo.',
  }),
  pt: ({ url, company, inviter, days }) => ({
    subject: `${company} convida você para a equipe no Lume`,
    title: `Entre na equipe de ${company}`,
    paragraphs: [
      `${inviter} convida você para atender com o Lume os clientes de ${company}. Você poderá ver a tela deles e ajudar a distância, sempre com a permissão deles.`,
      `Entre com este mesmo endereço de e-mail. O convite expira em ${days} dias.`,
    ],
    button: { label: 'Ver o convite', url },
    note: 'Se você não conhece quem está convidando, pode ignorar este e-mail.',
  }),
  en: ({ url, company, inviter, days }) => ({
    subject: `${company} invites you to its team on Lume`,
    title: `Join the team at ${company}`,
    paragraphs: [
      `${inviter} invites you to help the customers of ${company} with Lume. You will be able to see their screen and help them remotely, always with their permission.`,
      `Sign in with this same address. The invitation expires in ${days} days.`,
    ],
    button: { label: 'See the invitation', url },
    note: 'If you do not know who is inviting you, you can ignore this message.',
  }),
};
