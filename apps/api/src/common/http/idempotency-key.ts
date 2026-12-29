import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { type Request } from 'express';
import { z } from 'zod';

const idempotencyKeySchema = z.string().trim().min(1).max(120).optional();

/**
 * The `Idempotency-Key` header: the caller's own name for a request, so that
 * sending it again after a cut does not do it twice. Undefined without one.
 */
export const IdempotencyKey = createParamDecorator(
  (_: unknown, context: ExecutionContext): string | undefined =>
    idempotencyKeySchema.parse(
      context.switchToHttp().getRequest<Request>().headers['idempotency-key'],
    ),
);
