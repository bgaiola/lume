import { type CaptureFrameState, type JoinSessionResponse } from '@lume/protocol';
import { SessionChat } from '@lume/ui';
import { LumeHost, type LumePeerState } from '@lume/webrtc';
import { Loader2, Maximize, Minimize, X, Monitor } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { SessionInvitation } from './session-invitation';
import { SessionNotes } from './session-notes';
import { TechnicianTools } from './technician-tools';

import { env } from '@/lib/env';

interface LiveSessionViewProps {
  sessionCode: string;
  joinUrl: string;
  /**
   * Session-scoped credential from `POST /v1/sessions/:code/host-token`.
   * The account token is not accepted by the signaling service any more:
   * it proves who you are, not which session you may host.
   */
  hostToken: string;
  signalingUrl?: string;
  /** Optional metadata coming from the API (host name, organization). */
  hostName?: string;
  organizationName?: string | null;
  /** Optional client display name once the customer has joined. */
  clientName?: string | null;
  /** Session-specific relay configuration issued to the technician. */
  iceServers?: JoinSessionResponse['iceServers'];
}

const STATE_COPY: Record<LumePeerState, string> = {
  idle: 'Preparando',
  'signaling-connecting': 'Conectando',
  'awaiting-peer': 'Esperando al cliente',
  negotiating: 'Estableciendo conexión',
  connected: 'En vivo',
  reconnecting: 'Reconectando',
  closed: 'Sesión cerrada',
};

const DEFAULT_ICE_SERVERS: JoinSessionResponse['iceServers'] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

interface ConnectionStats {
  rttMs: number | null;
  fps: number | null;
  width: number | null;
  height: number | null;
  /** 'p2p' | 'relay' | null. Null while the candidate pair is unknown. */
  transport: 'p2p' | 'relay' | null;
}

const EMPTY_STATS: ConnectionStats = {
  rttMs: null,
  fps: null,
  width: null,
  height: null,
  transport: null,
};

function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function pickQualityLabel(stats: ConnectionStats): string {
  if (!stats.height) {
    return '...';
  }
  if (stats.height >= 2000) {
    return '4K';
  }
  if (stats.height >= 1400) {
    return 'QHD';
  }
  if (stats.height >= 1000) {
    return 'Full HD';
  }
  if (stats.height >= 700) {
    return 'HD';
  }
  return 'SD';
}

export function LiveSessionView({
  sessionCode,
  joinUrl,
  hostToken,
  signalingUrl = env.signalingUrl,
  hostName,
  organizationName,
  clientName,
  iceServers,
}: LiveSessionViewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<LumeHost | null>(null);
  const [channel, setChannel] = useState<RTCDataChannel | null>(null);
  const [state, setState] = useState<LumePeerState>('idle');
  const [hasPicture, setHasPicture] = useState(false);
  const [needsPlay, setNeedsPlay] = useState(false);
  const [captureState, setCaptureState] = useState<CaptureFrameState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const wantsFullscreen = useRef(false);
  const [connectedAt, setConnectedAt] = useState<number | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  const [stats, setStats] = useState<ConnectionStats>(EMPTY_STATS);

  function leaveFullscreen() {
    wantsFullscreen.current = false;
    setIsFullscreen(false);
    setToolsOpen(false);
    if (document.fullscreenElement === containerRef.current && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
  }

  function toggleFullscreen() {
    const room = containerRef.current;
    if (!room) {
      return;
    }
    if (wantsFullscreen.current) {
      leaveFullscreen();
      return;
    }
    // The expanded layout also works in Mobile Safari when element fullscreen is unavailable.
    wantsFullscreen.current = true;
    setIsFullscreen(true);
    if (room.requestFullscreen && document.fullscreenEnabled) {
      void room
        .requestFullscreen()
        .then(async () => {
          if (!wantsFullscreen.current && document.fullscreenElement === room) {
            await document.exitFullscreen();
          }
        })
        .catch(() => undefined);
    }
  }

  useEffect(() => {
    if (!isFullscreen) {
      return;
    }
    const onChange = () => {
      if (!document.fullscreenElement) {
        leaveFullscreen();
      }
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        leaveFullscreen();
      }
    };
    // Keep focus inside the expanded room, including during Safari's CSS fallback.
    const surrounding: { element: HTMLElement; inert: boolean }[] = [];
    let branch = containerRef.current as HTMLElement | null;
    while (branch && branch !== document.body && branch.parentElement) {
      for (const sibling of branch.parentElement.children) {
        if (sibling !== branch && sibling instanceof HTMLElement) {
          surrounding.push({ element: sibling, inert: sibling.inert });
          sibling.inert = true;
        }
      }
      branch = branch.parentElement;
    }
    const room = containerRef.current;
    const viewport = window.visualViewport;
    const fitViewport = () => {
      if (viewport && room && viewport.scale === 1) {
        room.style.setProperty('--room-height', viewport.height + 'px');
        room.style.setProperty('--room-top', viewport.offsetTop + 'px');
      }
    };
    fitViewport();
    viewport?.addEventListener('resize', fitViewport);
    viewport?.addEventListener('scroll', fitViewport);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('keydown', onEscape);
    return () => {
      viewport?.removeEventListener('resize', fitViewport);
      viewport?.removeEventListener('scroll', fitViewport);
      room?.style.removeProperty('--room-height');
      room?.style.removeProperty('--room-top');
      document.body.style.overflow = overflow;
      for (const { element, inert } of surrounding) {
        element.inert = inert;
      }
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('keydown', onEscape);
    };
  }, [isFullscreen]);

  useEffect(() => {
    leaveFullscreen();
  }, [sessionCode]);

  useEffect(() => {
    setErrorMessage(null);
    setState('idle');
    setConnectedAt(null);
    setStats(EMPTY_STATS);

    const host = new LumeHost({
      signalingUrl,
      hostToken,
      sessionCode,
      iceServers: (iceServers ?? DEFAULT_ICE_SERVERS) as RTCIceServer[],
    });
    hostRef.current = host;

    setChannel(null);
    host.on('assistance', setChannel);
    const video = videoRef.current;
    let frameCallback: number | undefined;
    const clearPicture = () => {
      if (frameCallback !== undefined) {
        video?.cancelVideoFrameCallback(frameCallback);
      }
      frameCallback = undefined;
      if (video) {
        video.srcObject = null;
      }
      setHasPicture(false);
      setNeedsPlay(false);
      setCaptureState(null);
    };
    clearPicture();
    host.on('peerLeft', () => {
      clearPicture();
      setConnectedAt(null);
      setChannel(null);
    });
    host.on('stateChange', ({ state: peerState }) => {
      setState(peerState);
      if (peerState === 'connected') {
        setConnectedAt((prev) => prev ?? Date.now());
      }
    });
    host.on('stream', ({ stream }) => {
      if (!video || video.srcObject === stream) {
        return;
      }
      setHasPicture(false);
      setNeedsPlay(false);
      if (frameCallback !== undefined) {
        video.cancelVideoFrameCallback(frameCallback);
      }
      video.srcObject = stream;
      if (typeof video.requestVideoFrameCallback === 'function') {
        frameCallback = video.requestVideoFrameCallback(() => {
          if (video.srcObject === stream) {
            setHasPicture(true);
          }
        });
      }
      void video.play().catch(() => {
        if (video.srcObject === stream) {
          setNeedsPlay(true);
        }
      });
    });
    host.on('error', ({ message }) => {
      setErrorMessage(message);
    });
    host.on('disconnect', ({ message }) => {
      leaveFullscreen();
      clearPicture();
      setChannel(null);
      setErrorMessage(message ?? null);
      setState('closed');
    });

    void host
      .connect()
      .catch(() =>
        host.disconnect('signaling-error', 'Este navegador no permite iniciar la sesión.'),
      );

    return () => {
      host.disconnect('user');
      clearPicture();
      hostRef.current = null;
    };
  }, [sessionCode, hostToken, iceServers, signalingUrl]);

  const isConnected = state === 'connected';
  const waiting = state === 'awaiting-peer';
  const capturePaused = captureState === 'paused' || captureState === 'recovering';
  const showVideo = isConnected && hasPicture && !capturePaused;
  const stageMessage =
    capturePaused && isConnected
      ? captureState === 'paused'
        ? 'Imagen en pausa. En el ordenador, vuelve a poner delante la ventana compartida.'
        : 'Recuperando la imagen compartida…'
      : isConnected
        ? 'Esperando la primera imagen…'
        : STATE_COPY[state];
  const statusLabel =
    capturePaused && isConnected
      ? captureState === 'paused'
        ? 'Imagen en pausa'
        : 'Recuperando la imagen'
      : showVideo
        ? 'En vivo'
        : stageMessage;

  // Tick once per second while connected, for the timer. Don't run when
  // disconnected to avoid pointless renders.
  useEffect(() => {
    if (!connectedAt) {
      return;
    }
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [connectedAt]);

  // Poll RTCPeerConnection.getStats() every 1s while connected. Picks the
  // first peer (Phase 1 only ever has one customer per session).
  useEffect(() => {
    if (!isConnected) {
      return;
    }
    let cancelled = false;
    let lastFramesDecoded = 0;
    let lastTimestamp = 0;

    const tick = async (): Promise<void> => {
      const host = hostRef.current;
      if (!host) {
        return;
      }
      const pcs = Array.from(host.peerConnections.values());
      const pc = pcs[0];
      if (!pc) {
        return;
      }

      try {
        const report = await pc.getStats();
        let rttMs: number | null = null;
        let width: number | null = null;
        let height: number | null = null;
        let transport: ConnectionStats['transport'] = null;
        let framesDecoded = 0;
        let videoTimestamp = 0;
        let selectedPairId: string | null = null;
        const candidates = new Map<string, { type: string }>();

        report.forEach((stat) => {
          if (stat.type === 'transport' && typeof stat.selectedCandidatePairId === 'string') {
            selectedPairId = stat.selectedCandidatePairId;
          }
          if (stat.type === 'local-candidate' || stat.type === 'remote-candidate') {
            candidates.set(stat.id, { type: stat.candidateType ?? 'host' });
          }
          if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
            if (typeof stat.frameWidth === 'number') {
              width = stat.frameWidth;
            }
            if (typeof stat.frameHeight === 'number') {
              height = stat.frameHeight;
            }
            if (typeof stat.framesDecoded === 'number') {
              framesDecoded = stat.framesDecoded;
            }
            if (typeof stat.timestamp === 'number') {
              videoTimestamp = stat.timestamp;
            }
          }
        });

        report.forEach((stat) => {
          if (stat.type !== 'candidate-pair') {
            return;
          }
          const isSelected =
            stat.id === selectedPairId || stat.selected === true || stat.nominated === true;
          if (!isSelected) {
            return;
          }
          if (typeof stat.currentRoundTripTime === 'number') {
            rttMs = Math.round(stat.currentRoundTripTime * 1000);
          }
          const local =
            typeof stat.localCandidateId === 'string'
              ? candidates.get(stat.localCandidateId)
              : undefined;
          const remote =
            typeof stat.remoteCandidateId === 'string'
              ? candidates.get(stat.remoteCandidateId)
              : undefined;
          if (local?.type === 'relay' || remote?.type === 'relay') {
            transport = 'relay';
          } else if (local || remote) {
            transport = 'p2p';
          }
        });

        let fps: number | null = null;
        if (lastFramesDecoded && videoTimestamp > lastTimestamp) {
          const dtSec = (videoTimestamp - lastTimestamp) / 1000;
          if (dtSec > 0) {
            fps = Math.max(0, Math.round((framesDecoded - lastFramesDecoded) / dtSec));
          }
        }
        lastFramesDecoded = framesDecoded;
        lastTimestamp = videoTimestamp;

        if (!cancelled) {
          setStats({ rttMs, fps, width, height, transport });
        }
      } catch {
        // getStats can fail right after disconnect; ignore.
      }
    };

    void tick();
    const id = window.setInterval(() => void tick(), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [isConnected]);

  const handleStop = (): void => {
    hostRef.current?.disconnect('user');
  };

  const elapsedSeconds = connectedAt ? (now - connectedAt) / 1000 : 0;
  const elapsedLabel = formatElapsed(elapsedSeconds);
  const frameTitle = [clientName ?? 'Cliente', hostName && `con ${hostName}`, organizationName]
    .filter(Boolean)
    .join(' · ');
  const finished = state === 'closed';
  return (
    <>
      <header className="room-head">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h1 className="section-title">
            Sesión <span className="font-mono text-[.85em] tracking-wide">{sessionCode}</span>
          </h1>
          <p
            role="status"
            className={
              showVideo ? 'text-sm font-semibold text-primary' : 'text-sm text-ink-secondary'
            }
          >
            {statusLabel}
          </p>
          {connectedAt && !finished && <span className="text-sm tabular-nums">{elapsedLabel}</span>}
        </div>
        {!finished && (
          <button className="action-stop" onClick={handleStop}>
            <X size={16} aria-hidden />
            Finalizar sesión
          </button>
        )}
      </header>
      <div
        ref={containerRef}
        className="room-layout mt-3"
        data-expanded={isFullscreen || undefined}
      >
        <section className="stage" aria-label="Visor de la sesión">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-1">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <Monitor size={17} aria-hidden />
              <span className="truncate">{frameTitle}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3">
              <button
                className="flex min-h-11 items-center gap-2 text-sm hover:underline"
                type="button"
                aria-pressed={isFullscreen}
                onClick={toggleFullscreen}
              >
                {isFullscreen ? (
                  <Minimize size={16} aria-hidden />
                ) : (
                  <Maximize size={16} aria-hidden />
                )}
                {isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
              </button>
              {isFullscreen && (
                <button
                  type="button"
                  className="min-h-11 text-sm hover:underline"
                  aria-expanded={toolsOpen}
                  aria-controls="room-tools"
                  onClick={() => setToolsOpen((open) => !open)}
                >
                  Herramientas y chat
                </button>
              )}
            </div>
          </div>
          <div className={waiting ? 'relative' : 'stage-view'}>
            <video
              ref={videoRef}
              onPlaying={(event) => {
                const video = event.currentTarget;
                setNeedsPlay(false);
                if (
                  typeof video.requestVideoFrameCallback !== 'function' &&
                  video.readyState >= 2 &&
                  video.videoWidth > 0
                ) {
                  setHasPicture(true);
                }
              }}
              autoPlay
              playsInline
              muted
              tabIndex={showVideo ? 0 : -1}
              aria-label="Pantalla compartida"
              className={`absolute inset-0 h-full w-full object-contain ${showVideo ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
            />
            {waiting && (
              <SessionInvitation key={sessionCode} code={sessionCode} joinUrl={joinUrl} />
            )}
            {!waiting && !showVideo && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
                {!finished && !capturePaused && !needsPlay && (
                  <Loader2 className="animate-spin" size={22} aria-hidden />
                )}
                <p>{stageMessage}</p>
                {needsPlay && !finished && (
                  <button
                    type="button"
                    className="action-secondary"
                    onClick={() => void videoRef.current?.play().catch(() => setNeedsPlay(true))}
                  >
                    Ver pantalla
                  </button>
                )}
              </div>
            )}
            {errorMessage && (
              <div
                role="alert"
                className="absolute inset-x-2 bottom-2 bg-white px-3 py-2 text-sm text-danger"
              >
                {errorMessage}
              </div>
            )}
          </div>
        </section>
        <aside
          id="room-tools"
          hidden={isFullscreen && !toolsOpen}
          className="min-w-0"
          aria-label="Herramientas de la sesión"
        >
          <h2 className="section-title mb-4">Herramientas</h2>
          {isConnected && channel ? (
            <TechnicianTools
              onCaptureStateChange={setCaptureState}
              channel={channel}
              videoRef={videoRef}
              code={sessionCode}
              pictureVisible={showVideo}
            />
          ) : (
            <p className="mb-4 text-sm text-ink-secondary">
              {finished
                ? 'La sesión ha terminado.'
                : 'El control, las capturas y la grabación estarán disponibles cuando se conecte el cliente.'}
            </p>
          )}
          {isConnected && channel && (
            <SessionChat key={sessionCode} channel={channel} peer="cliente" />
          )}
          {isFullscreen && !finished && (
            <button type="button" className="action-stop my-2" onClick={handleStop}>
              <X size={16} aria-hidden />
              Finalizar sesión
            </button>
          )}
          <SessionNotes key={sessionCode} code={sessionCode} />
          {isConnected && (
            <details className="border-b border-line py-1">
              <summary className="cursor-pointer py-3 font-medium">Datos de conexión</summary>
              <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm text-ink-secondary">
                <dt>Resolución</dt>
                <dd>
                  {stats.width && stats.height
                    ? `${stats.width} × ${stats.height} (${pickQualityLabel(stats)})`
                    : 'Pendiente'}
                </dd>
                <dt>Latencia</dt>
                <dd>{stats.rttMs === null ? 'Pendiente' : `${stats.rttMs} ms`}</dd>
                <dt>Fotogramas</dt>
                <dd>{stats.fps === null ? 'Pendiente' : `${stats.fps} fps`}</dd>
                <dt>Conexión</dt>
                <dd>
                  {stats.transport === 'relay'
                    ? 'Retransmitida'
                    : stats.transport === 'p2p'
                      ? 'Directa'
                      : 'Pendiente'}
                </dd>
              </dl>
            </details>
          )}
        </aside>
      </div>
    </>
  );
}
