import { cuidSchema, sessionCodeSchema } from '@lume/protocol';
import { Injectable, NotFoundException, type PipeTransform } from '@nestjs/common';

/** One session, named by its id or by the code in the address of the panel. */
export type SessionKey = { id: string } | { code: string };

/** The same words whether it does not exist or belongs to somebody else. */
export const sessionNotFound = (): Error => new NotFoundException('Session not found');

@Injectable()
export class SessionKeyPipe implements PipeTransform<string, SessionKey> {
  transform(value: string): SessionKey {
    const code = sessionCodeSchema.safeParse(value);
    if (code.success) {
      return { code: code.data };
    }
    const id = cuidSchema.safeParse(value);
    if (id.success) {
      return { id: id.data };
    }
    throw sessionNotFound();
  }
}
