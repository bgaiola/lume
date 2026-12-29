import { createHash, randomBytes } from 'node:crypto';

/** Random and safe in a URL, a cookie or a header. */
export const newSecret = (bytes = 32): string => randomBytes(bytes).toString('base64url');

/**
 * What the database keeps in place of a secret: enough to recognise it, no use
 * to whoever reads the table. A plain digest is only right for long random
 * values, which cannot be guessed one by one.
 */
export const digestOf = (secret: string): string =>
  createHash('sha256').update(secret, 'utf8').digest('hex');
