import { type AuthenticatedUser } from '@lume/protocol';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

import { type Caller, type RequestWithCaller } from './auth.guard';

function callerOf(context: ExecutionContext): Caller {
  const { caller } = context.switchToHttp().getRequest<RequestWithCaller>();
  if (!caller) {
    throw new Error('This route needs AuthGuard to know who is asking');
  }
  return caller;
}

/** Whoever is asking: a person, or the customer of one session. */
export const CurrentCaller = createParamDecorator((_: unknown, context: ExecutionContext) =>
  callerOf(context),
);

/** The person asking. Only for routes that do not take customers. */
export const CurrentUser = createParamDecorator(
  (_: unknown, context: ExecutionContext): AuthenticatedUser => {
    const caller = callerOf(context);
    if (caller.kind !== 'person') {
      throw new Error('This route takes customers: use CurrentCaller');
    }
    return caller.user;
  },
);

/** The sign-in the request comes from, or null for whoever only has the link of a session. */
export const CurrentSignIn = createParamDecorator(
  (_: unknown, context: ExecutionContext): string | null => {
    const caller = callerOf(context);
    return caller.kind === 'person' ? caller.signInId : null;
  },
);
