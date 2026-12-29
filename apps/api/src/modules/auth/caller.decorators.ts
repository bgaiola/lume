import { type AuthenticatedUser } from '@lume/protocol';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

import { type Attendant, type Caller, type RequestWithCaller } from './auth.guard';

function callerOf(context: ExecutionContext): Caller {
  const { caller } = context.switchToHttp().getRequest<RequestWithCaller>();
  if (!caller) {
    throw new Error('This route needs AuthGuard to know who is asking');
  }
  return caller;
}

function personAt(context: ExecutionContext): Extract<Caller, { kind: 'person' }> {
  const caller = callerOf(context);
  if (caller.kind !== 'person') {
    throw new Error('This route takes more than people who have signed in');
  }
  return caller;
}

/** Whoever is asking, on the routes that also take the customer. */
export const CurrentCaller = createParamDecorator((_: unknown, context: ExecutionContext) =>
  callerOf(context),
);

/** Whoever attends, on the routes that also take the link of a session. */
export const CurrentAttendant = createParamDecorator(
  (_: unknown, context: ExecutionContext): Attendant => {
    const caller = callerOf(context);
    if (caller.kind === 'customer') {
      throw new Error('This route takes customers: use CurrentCaller');
    }
    return caller;
  },
);

/** The person asking, on all the others. */
export const CurrentUser = createParamDecorator(
  (_: unknown, context: ExecutionContext): AuthenticatedUser => personAt(context).user,
);

/** The sign-in their request comes from. */
export const CurrentSignIn = createParamDecorator(
  (_: unknown, context: ExecutionContext): string => personAt(context).signInId,
);
