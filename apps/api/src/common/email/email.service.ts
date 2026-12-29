import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';

import { type AppConfig } from '../config/app.config';

import { renderHtml, renderText, type Message } from './layout';

/** Somebody is looking at a screen while the message leaves. */
const deliveryLimitMs = 10_000;

@Injectable()
export class EmailService {
  private readonly log = new Logger(EmailService.name);
  private readonly resend: Resend | null;

  constructor(private readonly config: ConfigService<AppConfig, true>) {
    const apiKey = this.config.get('resendApiKey', { infer: true });
    this.resend = apiKey ? new Resend(apiKey) : null;
    if (!this.resend) {
      this.log.warn('RESEND_API_KEY not set, so no message can be sent');
    }
  }

  async sendAccess({
    to,
    url,
    code,
    minutes,
  }: {
    to: string;
    url: string;
    code: string;
    minutes: number;
  }): Promise<void> {
    await this.send(to, {
      subject: 'Tu código y enlace de acceso a Lume',
      title: 'Entra en Lume',
      paragraphs: [
        `Tu código de acceso es ${code}. Escríbelo en Lume o pulsa el botón para entrar.`,
        `El código y el botón caducan en ${minutes} minutos, y solo puedes usar uno de los dos.`,
      ],
      code,
      button: { label: 'Entrar en Lume', url },
      note: 'Si no has pedido este correo, no tienes que hacer nada: nadie puede entrar sin él.',
    });
  }

  async sendInvitation({
    to,
    url,
    organizationName,
    invitedBy,
    days,
  }: {
    to: string;
    url: string;
    organizationName: string;
    invitedBy: string;
    days: number;
  }): Promise<void> {
    await this.send(to, {
      subject: `${oneLine(organizationName)} te invita a su equipo en Lume`,
      title: `Únete al equipo de ${oneLine(organizationName)}`,
      paragraphs: [
        `${oneLine(invitedBy)} te invita a atender con Lume a los clientes de ${oneLine(organizationName)}. Podrás ver su pantalla y ayudarles a distancia, siempre con su permiso.`,
        `Entra con esta misma dirección de correo. La invitación caduca en ${days} días.`,
      ],
      button: { label: 'Ver la invitación', url },
      note: 'Si no conoces a quien te invita, puedes ignorar este correo.',
    });
  }

  private async send(to: string, message: Message): Promise<void> {
    if (!this.resend) {
      if (this.config.get('nodeEnv', { infer: true }) === 'production') {
        throw undelivered();
      }
      // On a developer's machine the log is the mailbox.
      const { subject, code, button } = message;
      this.log.warn({ to, url: button.url, code }, `[dev] would have sent: ${subject}`);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { error } = await Promise.race([
      this.resend.emails.send({
        from: this.config.get('emailFrom', { infer: true }),
        replyTo: this.config.get('emailReplyTo', { infer: true }),
        to,
        subject: message.subject,
        html: renderHtml(message),
        text: renderText(message),
      }),
      new Promise<{ error: { name: string; message: string } }>((resolve) => {
        const error = { name: 'timeout', message: `no answer in ${deliveryLimitMs} ms` };
        timer = setTimeout(() => resolve({ error }), deliveryLimitMs);
      }),
    ]).finally(() => clearTimeout(timer));
    if (error) {
      // The provider may quote the address. The log does not need to know whose it was.
      const reason = `${error.name}: ${error.message}`.replace(/\S+@\S+/g, '[address]');
      this.log.error({ reason }, 'could not send a message');
      throw undelivered();
    }
  }
}

/** A name with a line break in it would otherwise reach a header of the message. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

const undelivered = (): Error =>
  new ServiceUnavailableException(
    'No hemos podido enviar el correo. Inténtalo de nuevo dentro de unos minutos.',
  );
