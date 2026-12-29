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

/** Something has changed in how somebody gets into their account. */
export type NoticeFacts =
  | { what: 'on' | 'off' }
  /** They came in without their phone. */
  | { what: 'recovered'; left: number }
  /** Whoever runs their company turned it off for them. */
  | { what: 'reset'; who: string };

type Told = Pick<Message, 'subject' | 'paragraphs'>;

const notice =
  (words: { tell: (facts: NoticeFacts) => Told; button: string; note: string }) =>
  (facts: NoticeFacts, url: string): Message => {
    const { subject, paragraphs } = words.tell(facts);
    const button = { label: words.button, url };
    return { subject, title: subject, paragraphs, button, note: words.note };
  };

export const noticeMessage: Readonly<Record<Language, ReturnType<typeof notice>>> = {
  es: notice({
    tell: (facts) => {
      switch (facts.what) {
        case 'on':
          return {
            subject: 'Has activado la verificación en dos pasos de Lume',
            paragraphs: [
              'Desde ahora, para entrar en tu cuenta hace falta también el código de tu aplicación.',
              'Guarda tus códigos de recuperación en un lugar seguro. Con ellos podrás entrar si pierdes el teléfono.',
            ],
          };
        case 'off':
          return {
            subject: 'Has desactivado la verificación en dos pasos de Lume',
            paragraphs: [
              'Desde ahora, para entrar en tu cuenta basta con el código que te enviamos por correo.',
            ],
          };
        case 'recovered':
          return {
            subject: 'Has entrado en Lume con un código de recuperación',
            paragraphs: [
              `Ese código ya no sirve. Códigos sin usar: ${facts.left}.`,
              'Puedes crear otros nuevos en tus ajustes.',
            ],
          };
        case 'reset':
          return {
            subject: `${facts.who} ha desactivado tu verificación en dos pasos de Lume`,
            paragraphs: [
              'Desde ahora, para entrar en tu cuenta basta con el código que te enviamos por correo.',
              'Cuando vuelvas a tener tu teléfono, actívala otra vez en tus ajustes.',
            ],
          };
      }
    },
    button: 'Abrir mis ajustes',
    note: 'Si no sabías nada de esto, contesta a este correo cuanto antes.',
  }),
  pt: notice({
    tell: (facts) => {
      switch (facts.what) {
        case 'on':
          return {
            subject: 'Você ativou a verificação em duas etapas do Lume',
            paragraphs: [
              'A partir de agora, para entrar na sua conta também é preciso o código do seu aplicativo.',
              'Guarde seus códigos de recuperação em um lugar seguro. Com eles você poderá entrar se perder o celular.',
            ],
          };
        case 'off':
          return {
            subject: 'Você desativou a verificação em duas etapas do Lume',
            paragraphs: [
              'A partir de agora, para entrar na sua conta basta o código que enviamos por e-mail.',
            ],
          };
        case 'recovered':
          return {
            subject: 'Você entrou no Lume com um código de recuperação',
            paragraphs: [
              `Esse código não serve mais. Códigos sem usar: ${facts.left}.`,
              'Você pode criar outros novos nas suas configurações.',
            ],
          };
        case 'reset':
          return {
            subject: `${facts.who} desativou sua verificação em duas etapas do Lume`,
            paragraphs: [
              'A partir de agora, para entrar na sua conta basta o código que enviamos por e-mail.',
              'Quando você tiver seu celular de novo, ative-a outra vez nas suas configurações.',
            ],
          };
      }
    },
    button: 'Abrir minhas configurações',
    note: 'Se você não sabia de nada disso, responda a este e-mail o quanto antes.',
  }),
  en: notice({
    tell: (facts) => {
      switch (facts.what) {
        case 'on':
          return {
            subject: 'You have turned on two-step verification in Lume',
            paragraphs: [
              'From now on, signing in to your account also takes the code from your app.',
              'Keep your recovery codes somewhere safe. With them you can sign in if you lose your phone.',
            ],
          };
        case 'off':
          return {
            subject: 'You have turned off two-step verification in Lume',
            paragraphs: [
              'From now on, the code we send you by email is enough to sign in to your account.',
            ],
          };
        case 'recovered':
          return {
            subject: 'You have signed in to Lume with a recovery code',
            paragraphs: [
              `That code no longer works. Unused codes: ${facts.left}.`,
              'You can create new ones in your settings.',
            ],
          };
        case 'reset':
          return {
            subject: `${facts.who} has turned off your two-step verification in Lume`,
            paragraphs: [
              'From now on, the code we send you by email is enough to sign in to your account.',
              'When you have your phone again, turn it back on in your settings.',
            ],
          };
      }
    },
    button: 'Open my settings',
    note: 'If this comes as a surprise, answer this message as soon as you can.',
  }),
};
