import { type JoinSessionResponse, type SessionInfoResponse } from '@lume/protocol';
import { t, useObservable } from '@lume/ui';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';

import { CustomerSession } from './customer-session';
import { describeDevice, describeSelf, type Device } from './device';
import { EndedScreen } from './ended-screen';
import { rememberedSeat } from './memory';
import { Notice } from './notice';
import { SessionScreen } from './session-screen';
import { WelcomeScreen } from './welcome-screen';

import { canRetry, fetchSessionInfo, joinSession, reportAs } from '@/lib/api';

interface Inside {
  joined: JoinSessionResponse;
  session: CustomerSession;
}
interface Failure {
  message: string;
  retry: boolean;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : t('No se ha podido entrar. Vuelve a intentarlo.');

/** How often to look whether the seat taken by another device is free, and for how long. */
const busyRetryMs = 5_000;
const busyRetries = 20;

/** One customer with one code, from the first question to the goodbye. */
export function Visit({ code }: { code: string }): JSX.Element {
  const [device, setDevice] = useState<Device | null>(null);
  const [info, setInfo] = useState<SessionInfoResponse | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [inside, setInside] = useState<Inside | null>(null);
  const [entering, setEntering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = useRef<CustomerSession | null>(null);
  /** Times in a row that the seat was found taken. */
  const taken = useRef(0);

  const enter = useCallback(
    async (self: Device): Promise<CustomerSession | null> => {
      setEntering(true);
      setError(null);
      try {
        const joined = await joinSession(code, {
          metadata: await describeDevice(),
          previousToken: rememberedSeat(code)?.token,
        });
        const session = new CustomerSession(joined, self, reportAs(code, joined.joinToken));
        current.current = session;
        session.enter();
        setInside({ joined, session });
        return session;
      } catch (problem) {
        setInside(null);
        if (canRetry(problem)) {
          setError(messageOf(problem));
        } else {
          setFailure({ message: messageOf(problem), retry: false });
        }
        return null;
      } finally {
        setEntering(false);
      }
    },
    [code],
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
          setFailure({ message: messageOf(problem), retry: canRetry(problem) });
        }
      });
    return () => {
      wanted = false;
    };
  }, [code, attempt, enter]);

  useEffect(() => {
    const goodbye = () => current.current?.leave({ closing: true });
    // A page brought back from the browser's memory has nothing alive in it.
    const back = ({ persisted }: PageTransitionEvent) => persisted && window.location.reload();
    window.addEventListener('pagehide', goodbye);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('pagehide', goodbye);
      window.removeEventListener('pageshow', back);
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
      taken={taken}
      onReturn={() => enter(device)}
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
  taken,
  onReturn,
}: Inside & {
  info: SessionInfoResponse;
  device: Device;
  entering: boolean;
  error: string | null;
  taken: MutableRefObject<number>;
  onReturn: () => Promise<unknown>;
}) {
  const { link, ended } = useObservable(session);
  const [moved, setMoved] = useState(false);
  const seated = link !== 'idle' && link !== 'signaling-connecting' && link !== 'closed';
  const latestReturn = useRef(onReturn);
  latestReturn.current = onReturn;
  useEffect(() => {
    if (seated) {
      taken.current = 0;
    } else if (ended === 'busy' && taken.current < busyRetries) {
      taken.current += 1;
      const timer = setTimeout(() => void latestReturn.current(), busyRetryMs);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [seated, ended, taken]);

  return ended ? (
    <EndedScreen
      reason={ended}
      moved={moved}
      info={info}
      feedbackToken={joined.feedbackToken}
      met={session.met}
      returning={entering}
      error={error}
      onReturn={() => {
        taken.current = 0;
        void onReturn();
      }}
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
