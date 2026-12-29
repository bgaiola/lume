import { type Language } from '@lume/protocol';
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { type AppConfig } from '../config/app.config';

import { renderHtml, renderText } from './layout';
import {
  accessMessage,
  invitationMessage,
  noticeMessage,
  type AccessFacts,
  type InvitationFacts,
  type Message,
  type NoticeFacts,
} from './messages';

/** Somebody is looking at a screen while the message leaves. */
const deliveryLimitMs = 10_000;

interface Recipient {
  to: string;
  language: Language;
}
export type Notice = Recipient & NoticeFacts;

/** Hands each message to Resend, which delivers it. */
@Injectable()
export class EmailService {
  private readonly log = new Logger(EmailService.name);

  constructor(private readonly config: ConfigService<AppConfig, true>) {
    if (!this.config.get('resendApiKey', { infer: true })) {
      this.log.warn('RESEND_API_KEY not set, so no message can be sent');
    }
  }

  async sendAccess({ to, language, ...facts }: Recipient & AccessFacts): Promise<void> {
    await this.send({ to, language }, accessMessage[language](facts));
  }

  async sendInvitation({
    to,
    language,
    company,
    inviter,
    ...facts
  }: Recipient & InvitationFacts): Promise<void> {
    const names = { company: oneLine(company), inviter: oneLine(inviter) };
    await this.send({ to, language }, invitationMessage[language]({ ...facts, ...names }));
  }

  /**
   * Tells somebody that the way into their account has changed, in case it was
   * not them. What they did is done, whether the message arrives or not.
   */
  notify({ to, language, ...facts }: Notice): void {
    const url = new URL('/ajustes', this.config.get('lumePublicUrl', { infer: true })).toString();
    const known = facts.what === 'reset' ? { ...facts, who: oneLine(facts.who) } : facts;
    // A failure is already in the log.
    this.send({ to, language }, noticeMessage[language](known, url)).catch(() => undefined);
  }

  private async send({ to, language }: Recipient, message: Message): Promise<void> {
    const apiKey = this.config.get('resendApiKey', { infer: true });
    const { subject, code, button } = message;
    if (!apiKey) {
      if (this.config.get('nodeEnv', { infer: true }) === 'production') {
        throw undelivered();
      }
      // On a developer's machine the log is the mailbox.
      this.log.warn({ to, url: button.url, code }, `[dev] would have sent: ${subject}`);
      return;
    }
    try {
      const response = await fetch(`${this.config.get('resendBaseUrl', { infer: true })}/emails`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          // Without one, Resend refuses the request.
          'user-agent': 'lume-api',
        },
        body: JSON.stringify({
          from: this.config.get('emailFrom', { infer: true }),
          reply_to: this.config.get('emailReplyTo', { infer: true }),
          to,
          subject,
          html: renderHtml(message, language),
          text: renderText(message),
        }),
        signal: AbortSignal.timeout(deliveryLimitMs),
      });
      const answer = await response.text();
      if (!response.ok) {
        throw new Error(`${response.status} ${answer.slice(0, 300)}`);
      }
    } catch (error) {
      // The provider may quote the address. The log does not need to know whose it was.
      const reason = String(error).replace(/\S+@\S+/g, '[address]');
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
