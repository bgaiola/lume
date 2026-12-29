import { useEffect, useRef, useState } from 'react';

import { t } from './text';

/** The other person's voice. A browser may want a click before it makes any sound. */
export function VoiceOutput({ stream }: { stream: MediaStream }): JSX.Element {
  const audio = useRef<HTMLAudioElement>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (audio.current) {
      audio.current.srcObject = stream;
      void audio.current.play().then(
        () => setBlocked(false),
        () => setBlocked(true),
      );
    }
  }, [stream]);
  return (
    <>
      <audio ref={audio} />
      {blocked && (
        <button
          type="button"
          className="action-primary fixed bottom-4 left-4 z-10"
          onClick={() => void audio.current?.play().then(() => setBlocked(false))}
        >
          {t('Activar el sonido')}
        </button>
      )}
    </>
  );
}
