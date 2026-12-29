import { BadRequestException } from '@nestjs/common';
import { type NextFunction, type Request, type Response } from 'express';

/**
 * PostgreSQL stores neither a NUL nor half a character. The second one comes
 * from ordinary use, when a long name is cut in the middle of an emoji: it is
 * dropped as the body is read, and the rest of the text is kept.
 */
export function storable(_key: string, value: unknown): unknown {
  return typeof value === 'string' ? value.replace(/[\0\p{Surrogate}]/gu, '') : value;
}

/** In an address, a NUL is never an accident. */
export function refuseNulInUrl(req: Request, _res: Response, next: NextFunction): void {
  next(req.url.includes('%00') ? new BadRequestException('Malformed address') : undefined);
}
