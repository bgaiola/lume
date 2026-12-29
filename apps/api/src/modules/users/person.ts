import { randomBytes } from 'node:crypto';

import { type AuthenticatedUser } from '@lume/protocol';
import { type User } from '@prisma/client';

/**
 * An id for somebody new. The ones the database client makes have inside the
 * moment they were made, and a program sees the id of whoever it names: it
 * would learn who was already here, and since when.
 */
export const newPersonId = (): string => `c${randomBytes(12).toString('hex')}`;

/** What the API tells about a person, wherever it does. */
export function toAuthenticatedUser(user: User): AuthenticatedUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
    organizationId: user.organizationId,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}

/** How to call somebody who may not have written their name yet. */
export function nameOf(user: Pick<User, 'name' | 'email'>): string {
  return user.name ?? user.email.replace(/@.*$/, '');
}

/** In place of somebody who has erased their account. */
export const nobody = { name: 'Cuenta eliminada', email: '' };

/** An address that cannot exist, for the row that sessions given for a company still need. */
export const erasedDomain = '@lume.invalid';
export const erasedAddress = (id: string): string => `deleted-${id}${erasedDomain}`;
