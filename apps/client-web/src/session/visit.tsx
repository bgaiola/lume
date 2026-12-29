import { type JoinSessionResponse, type SessionInfoResponse } from '@lume/protocol';
import { someTechnician, t, useObservable } from '@lume/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

import { CustomerSession } from './customer-session';
import { describeDevice, describeSelf, type Device } from './device';
import { EndedScreen } from './ended-screen';
import { forgetSession, rememberedSeat } from './memory';
import { Notice } from './notice';
import { SessionScreen } from './session-screen';
import { WelcomeScreen } from './welcome-screen';

import { canRetry, fetchSessionInfo, joinSession, reportAs } from '@/lib/api';

interface Inside {
  /** The place that the service gave them. It lasts as long as the session. */
  joined: JoinSessionResponse;
  session: CustomerSession;
}
interface Failure {
  message: string;
  retry: boolean;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : t('No se ha podido entrar. Vuelve a intentarlo.');

/** How often to look whether the seat taken by another device is free. */
const busyRetryMs = 5_000;

/** One customer with one code, from the first question to the goodbye. */
export function Visit({
  code,
  onInside,
}: {
  code: string;
  /** Whether there is a session alive that would be lost by going elsewhere. */
  onInside?: (inside: boolean) => void;
}): JSX.Element {
  const [device, setDevice] = useState<Device | null>(null);
  const [info, setInfo] = useState<SessionInfoResponse | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [inside, setInside] = useState<Inside | null>(null);
  const [entering, setEntering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = useRef<CustomerSession | null>(null);
  /** This page is still about this code. */
  const here = useRef(false);

  /** Another technician has come. Nobody is given the name of the one before. */
  const learnName = useCallback(async () => {
    const call = (hostName: string) => setInfo((known) => known && { ...known, hostName });
    call(someTechnician());
    for (let wait = 1_000; here.current; wait *= 2) {
      try {
        call((await fetchSessionInfo(code)).hostName);
        return;
      } catch (problem) {
        if (!canRetry(problem)) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  }, [code]);

  /** Goes to the place they have, also when it was taken a moment ago. */
  const sit = useCallback(
    (joined: JoinSessionResponse, self: Device): CustomerSession => {
      const session = new CustomerSession(joined, self, reportAs(code, joined.joinToken));
      session.on('relieved', () => void learnName());
      current.current = session;
      session.enter();
      setInside({ joined, session });
      return session;
    },
    [code, learnName],
  );

  const enter = useCallback(
    async (self: Device): Promise<CustomerSession | null> => {
      setEntering(true);
      setError(null);
      try {
        const joined = await joinSession(code, {
          metadata: await describeDevice(),
          previousToken: rememberedSeat(code)?.token,
        });
        if (!here.current) {
          return null;
        }
        setInfo((known) => known && { ...known, hostName: joined.session.hostName });
        return sit(joined, self);
      } catch (problem) {
        setInside(null);
        if (canRetry(problem)) {
          setError(messageOf(problem));
        } else {
          forgetSession(code);
          setFailure({ message: messageOf(problem), retry: false });
        }
        return null;
      } finally {
        setEntering(false);
      }
    },
    [code, sit],
  );

  useEffect(() => {
    let wanted = true;
    setFailure(null);
    void Promise.all([fetchSessionInfo(code), describeSelf()])
      .then(async ([found, self]) => {
        if (!wanted) {
          return;
        }
        if (found.status === 'ENDED' || found.status === 'CANCELLED') {
          forgetSession(code);
          setFailure({
            message: t('Esta sesión ya ha terminado. Pide un código nuevo a tu técnico.'),
            retry: false,
          });
          return;
        }
        if (rememberedSeat(code)?.inside) {
          // The page was loaded again in the middle of the session.
          await enter(self);
        }
        setInfo(found);
        setDevice(self);
      })
      .catch((problem: unknown) => {
        if (wanted) {
          if (!canRetry(problem)) {
            forgetSession(code);
          }
          setFailure({ message: messageOf(problem), retry: canRetry(problem) });
        }
      });
    return () => {
      wanted = false;
    };
  }, [code, attempt, enter]);

  useEffect(() => {
    here.current = true;
    const goodbye = () => current.current?.leave({ closing: true });
    // A page brought back from the browser's memory has nothing alive in it.
    const back = ({ persisted }: PageTransitionEvent) => persisted && window.location.reload();
    window.addEventListener('pagehide', goodbye);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('pagehide', goodbye);
      window.removeEventListener('pageshow', back);
      // Nothing may stay alive without a screen that shows it and can stop it.
      here.current = false;
      current.current?.leave();
      current.current = null;
    };
  }, []);

  if (failure) {
    return (
      <Notice
        title={t('No se puede abrir la sesión')}
        text={failure.message}
        onRetry={failure.retry ? () => setAttempt((n) => n + 1) : undefined}
        another
      />
    );
  }
  if (!info || !device) {
    return <Notice title={t('Buscando la sesión {code}…', { code })} />;
  }
  if (!inside) {
    return (
      <WelcomeScreen
        info={info}
        device={device}
        entering={entering}
        error={error}
        onEnter={() => enter(device)}
      />
    );
  }
  return (
    <Room
      key={inside.joined.joinToken}
      {...inside}
      info={info}
      device={device}
      entering={entering}
      error={error}
      onInside={onInside}
      onReturn={() => enter(device)}
      onRetry={() => sit(inside.joined, device)}
    />
  );
}

function Room({
  session,
  joined,
  info,
  device,
  entering,
  error,
  onInside,
  onReturn,
  onRetry,
}: Inside & {
  info: SessionInfoResponse;
  device: Device;
  entering: boolean;
  error: string | null;
  onInside?: (inside: boolean) => void;
  onReturn: () => Promise<unknown>;
  onRetry: () => void;
}) {
  const { link, ended: over } = useObservable(session);
  const [moved, setMoved] = useState(false);
  const seated = link !== 'idle' && link !== 'signaling-connecting' && link !== 'closed';
  // Somebody else has their place. Each new try goes unnoticed until it is theirs.
  const [waiting, setWaiting] = useState(false);
  const ended = over ?? (waiting && !seated ? 'busy' : null);
  useEffect(() => {
    onInside?.(!ended);
    return () => onInside?.(false);
  }, [ended, onInside]);
  const retry = useRef(onRetry);
  retry.current = onRetry;
  useEffect(() => {
    if (seated) {
      setWaiting(false);
    }
    if (over !== 'busy') {
      return undefined;
    }
    setWaiting(true);
    const timer = setTimeout(() => retry.current(), busyRetryMs);
    return () => clearTimeout(timer);
  }, [seated, over]);

  return ended ? (
    <EndedScreen
      reason={ended}
      moved={moved}
      info={info}
      feedbackToken={joined.feedbackToken}
      met={session.met}
      returning={entering}
      error={error}
      onReturn={() => void onReturn()}
    />
  ) : (
    <SessionScreen
      session={session}
      info={info}
      device={device}
      onMove={() => {
        setMoved(true);
        session.leave();
      }}
    />
  );
}
