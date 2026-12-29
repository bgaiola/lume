import { t } from '@lume/ui';
import { useEffect, useRef, useState } from 'react';

/** What the camera is showing, with the place the technician points at. */
export function CameraView({
  stream,
  pointer,
}: {
  stream: MediaStream;
  pointer: { x: number; y: number } | null;
}): JSX.Element {
  const video = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState(3 / 4);
  useEffect(() => {
    if (video.current) {
      video.current.srcObject = stream;
      void video.current.play().catch(() => undefined);
    }
  }, [stream]);
  return (
    <div className="camera" style={{ aspectRatio: ratio }}>
      <video
        ref={video}
        muted
        playsInline
        aria-label={t('Lo que enseña tu cámara')}
        onResize={({ currentTarget: { videoWidth, videoHeight } }) =>
          setRatio(videoWidth / videoHeight || 3 / 4)
        }
      />
      {pointer && (
        <span
          className="camera-pointer"
          style={{ left: `${pointer.x * 100}%`, top: `${pointer.y * 100}%` }}
        />
      )}
    </div>
  );
}
