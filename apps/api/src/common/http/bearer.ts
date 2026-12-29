import { type Request } from 'express';

/** The credential of an `Authorization: Bearer ...` header, or null. */
export function bearerToken(req: Pick<Request, 'headers'>): string | null {
  const [scheme, token, ...rest] = (req.headers.authorization ?? '').trim().split(/\s+/);
  return scheme?.toLowerCase() === 'bearer' && token && rest.length === 0 ? token : null;
}
