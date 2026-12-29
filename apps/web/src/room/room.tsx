import { clipboardTextLimit, typedTextLimit, type HostTokenResponse } from '@lume/protocol';
import { ChatPanel, formatClock, someone, t, useObservable, VoiceOutput } from '@lume/ui';
import { type Transfer } from '@lume/webrtc';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker } from '@tanstack/react-router';
import {
  ArrowLeft,
  FolderOpen,
  Info,
  MessageSquareText,
  NotebookPen,
  Volume2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { endSession, readSession, reportTo, updateSession, type RoomAccess } from './access';
import { capture, takeName } from './capture';
import { EndedRoom } from './ended-room';
import { FilesPanel } from './files-panel';
import { InfoPanel, qualityOf, qualityWords } from './info-panel';
import { Invitation } from './invitation';
import { specialKeys } from './keyboard';
import { NotesPanel, useNotes } from './notes';
import { canRecord } from './recording';
import { Stage, StageCover, type PictureSize, type StageHandle } from './stage';
import { TechnicianRoom } from './technician-room';
import { Tool, Toolbar } from './toolbar';
import { permissionWords } from './words';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';
import { HandOver } from '@/panel/hand-over';

const panels = ['chat', 'files', 'notes', 'info'] as const;
type Panel = (typeof panels)[number];

interface Notice {
  id: number;
  text: string;
  bad?: boolean;
  action?: { label: string; run: () => void };
}
const noticeMs = 8_000;
const onMac = /Mac|iPhone|iPad/.test(navigator.platform);
const touch = window.matchMedia('(pointer: coarse)').matches;

/** The technician's place in one session, while this page is open. */
export function Room({ entry, access }: { entry: HostTokenResponse; access: RoomAccess }) {
  const [room, setRoom] = useState<TechnicianRoom | null>(null);
  useEffect(() => {
    const next = new TechnicianRoom(entry, reportTo(entry.session.code, access));
    next.enter();
    setRoom(next);
    const goodbye = () => next.leave();
    // A page brought back from the browser's memory has nothing alive in it.
    const back = ({ persisted }: PageTransitionEvent) => persisted && window.location.reload();
    window.addEventListener('pagehide', goodbye);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('pagehide', goodbye);
      window.removeEventListener('pageshow', back);
      next.leave();
    };
  }, [entry, access]);
  return room && <LiveRoom room={room} entry={entry} access={access} />;
}

function LiveRoom({
  room,
  entry,
  access,
}: {
  room: TechnicianRoom;
  entry: HostTokenResponse;
  access: RoomAccess;
}) {
  const { code } = entry.session;
  const { link, presence, ended, picture, voice, since, lostAt, stats } = useObservable(room);
  const { desk, chat, files, recording, microphone } = room;
  const { status: talking } = useObservable(microphone);
  const { customer, share, frame, permissions, customerTalks } = useObservable(desk);
  const { entries } = useObservable(chat);
  const { transfers } = useObservable(files);
  const recorded = useObservable(recording);

  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<StageHandle>(null);
  const [panel, setPanel] = useState<Panel | null>(touch ? null : 'chat');
  const [seen, setSeen] = useState(entries.length);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [shown, setShown] = useState(false);
  const [view, setView] = useState<PictureSize>('whole');
  const [fullscreen, setFullscreen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [ending, setEnding] = useState<'busy' | 'failed' | null>(null);
  const [askedToShare, setAskedToShare] = useState(false);
  const [handedTo, setHandedTo] = useState<string | null>(null);

  /* ---- Who is on the other side, and what is written about it ---- */
  const cache = useQueryClient();
  const detailKey = useMemo(() => ['sessions', 'detail', code], [code]);
  const { data: detail } = useQuery({
    queryKey: detailKey,
    queryFn: () => readSession(code, access),
    staleTime: Infinity,
  });
  useEffect(() => {
    if (presence === 'here') {
      // Their name and device are known from now on.
      void cache.invalidateQueries({ queryKey: detailKey });
    }
  }, [presence, cache, detailKey]);
  const name = detail?.session.clientName ?? entry.session.clientName;
  const peer = name ?? someone();
  const save = useCallback(
    async (changes: Parameters<typeof updateSession>[2]) => {
      cache.setQueryData(detailKey, await updateSession(code, access, changes));
      void cache.invalidateQueries({ queryKey: ['sessions', 'list'] });
    },
    [access, cache, code, detailKey],
  );
  const notes = useNotes(detail, save);

  /* ---- Things worth saying ---- */
  const counter = useRef(0);
  const tell = useCallback((text: string, extra: Omit<Notice, 'id' | 'text'> = {}) => {
    counter.current += 1;
    setNotice({ id: counter.current, text, ...extra });
  }, []);
  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = setTimeout(() => setNotice(null), noticeMs);
    return () => clearTimeout(timer);
  }, [notice]);

  /* ---- Captures and recordings ---- */
  const takeCapture = useCallback(async () => {
    const video = stage.current?.video;
    const image = video && (await capture(video));
    if (!desk.getState().customer?.features.length) {
      // For versions before 0.4 each permission covers one capture.
      desk.stop('capture');
    }
    if (!image) {
      tell(t('No se ha podido capturar la pantalla.'), { bad: true });
      return;
    }
    room.keep(image, takeName(code, 'png'));
    tell(t('Captura guardada en tus descargas.'), {
      action: {
        label: t('Copiar imagen'),
        run: () =>
          void navigator.clipboard
            .write([new ClipboardItem({ 'image/png': image })])
            .then(() => tell(t('Imagen copiada.')))
            .catch(() => tell(t('Este navegador no permite copiar imágenes.'), { bad: true })),
      },
    });
  }, [code, desk, room, tell]);
  const startRecording = useCallback(() => {
    const video = stage.current?.video;
    if (video?.srcObject instanceof MediaStream) {
      recording.start(video.srcObject, video, desk.getState().share?.source === 'camera');
    }
  }, [desk, recording]);

  const now = useRef({ peer, panel });
  now.current = { peer, panel };
  useEffect(() => {
    const who = () => now.current.peer;
    const undo = [
      desk.on('granted', ({ kind }) => {
        switch (kind) {
          case 'control':
            tell(t('Ya puedes controlar el equipo.'));
            if (!isWriting()) {
              stage.current?.takeKeyboard();
            }
            break;
          case 'capture':
            void takeCapture();
            break;
          case 'record':
            startRecording();
            break;
          case 'clipboard':
            tell(t('Portapapeles compartido: copia en un equipo y pega en el otro.'));
            break;
          case 'display':
            break;
        }
      }),
      desk.on('denied', ({ kind }) => tell(permissionWords[kind].denied(who()), { bad: true })),
      desk.on('ended', ({ kind, by }) => {
        if (by === 'customer') {
          tell(permissionWords[kind].withdrawn(who()));
        }
      }),
      desk.on('refused', ({ reason }) =>
        tell(
          reason === 'elevated'
            ? t(
                'Esa ventana es de un programa con permisos de administrador. {peer} tiene que pulsar «Reabrir como administrador» en Lume.',
                { peer: who() },
              )
            : t('{peer} no ha permitido usar ese programa a distancia.', { peer: who() }),
          { bad: true },
        ),
      ),
      room.on('copied', ({ text }) => {
        const copy = () =>
          navigator.clipboard.writeText(text).then(() => tell(t('Copiado también en tu equipo.')));
        void copy().catch(() =>
          tell(t('Hay texto copiado en el equipo de {peer}.', { peer: who() }), {
            action: { label: t('Copiarlo aquí'), run: () => void copy().catch(() => undefined) },
          }),
        );
      }),
      chat.on('message', ({ text }) => {
        if (now.current.panel !== 'chat') {
          tell(`${who()}: ${text.length > 120 ? `${text.slice(0, 120)}…` : text}`, {
            action: { label: t('Abrir el chat'), run: () => setPanel('chat') },
          });
        }
      }),
      files.on('offered', ({ name: file }) => {
        tell(t('{peer} quiere enviarte {file}.', { peer: who(), file }), {
          action: { label: t('Ver'), run: () => setPanel('files') },
        });
      }),
      files.on('finished', (transfer) => {
        const message = aboutFile(transfer, who());
        if (message) {
          tell(message, {
            bad: transfer.state !== 'done',
            ...(transfer.direction === 'in' && transfer.state === 'done'
              ? { action: { label: t('Guardar'), run: () => room.received.save(transfer) } }
              : {}),
          });
        }
      }),
      recording.on('saved', () => tell(t('Grabación guardada en tus descargas.'))),
      recording.on('failed', () => {
        room.giveBack('record');
        tell(t('La grabación se ha parado: no se ha podido seguir guardando.'), { bad: true });
      }),
    ];
    return () => undo.forEach((stop) => stop());
  }, [chat, desk, files, recording, room, startRecording, takeCapture, tell]);

  useEffect(() => {
    if (talking === 'blocked') {
      tell(t('El navegador no deja usar el micrófono. Revisa su permiso junto a la dirección.'), {
        bad: true,
      });
    }
  }, [talking, tell]);

  /* ---- Unread messages, also in the title of the tab ---- */
  const chatOpen = panel === 'chat';
  useEffect(() => {
    if (chatOpen) {
      setSeen(entries.length);
    }
  }, [chatOpen, entries.length]);
  const unread = chatOpen ? 0 : entries.slice(seen).filter(({ mine }) => !mine).length;
  useEffect(() => {
    const before = document.title;
    document.title = `${unread > 0 ? `(${unread}) ` : ''}${name ?? code} · Lume`;
    return () => {
      document.title = before;
    };
  }, [unread, name, code]);

  /* ---- The size of the window, with a phone's keyboard open too ---- */
  useEffect(() => {
    const { visualViewport: viewport } = window;
    const fit = () => {
      if (viewport?.scale === 1) {
        root.current?.style.setProperty('--room-height', `${viewport.height}px`);
        root.current?.style.setProperty('--room-top', `${viewport.offsetTop}px`);
      }
    };
    fit();
    viewport?.addEventListener('resize', fit);
    viewport?.addEventListener('scroll', fit);
    return () => {
      viewport?.removeEventListener('resize', fit);
      viewport?.removeEventListener('scroll', fit);
    };
  }, []);
  useEffect(() => {
    const change = () => setFullscreen(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      await root.current?.requestFullscreen();
      // Alt+Tab, Escape and the like go to the customer's computer while it lasts.
      await (navigator as { keyboard?: { lock?: () => Promise<void> } }).keyboard?.lock?.();
    } catch {
      // Not allowed here. The room already takes the whole window.
    }
  };

  /* ---- Leaving with something half done ---- */
  const moving = transfers.some(({ state }) => state === 'moving');
  const unfinished = !ended && (recorded.status !== 'idle' || moving);
  const blocker = useBlocker({
    shouldBlockFn: () => unfinished,
    enableBeforeUnload: () => unfinished,
    withResolver: true,
  });

  const finish = async () => {
    setEnding('busy');
    try {
      await notes.flush();
      await endSession(code, access);
      setAsking(false);
      setEnding(null);
    } catch {
      setEnding('failed');
    }
  };

  if (handedTo || (ended && ended !== 'user')) {
    return (
      <EndedRoom
        room={room}
        reason={handedTo ? 'handed-over' : (ended ?? 'user')}
        detail={detail}
        notes={notes}
        save={save}
        external={access.scope === 'session'}
        handedTo={handedTo}
      />
    );
  }

  const covered = frame !== null && frame !== 'visible';
  const reconnecting = link === 'reconnecting' && since !== null;
  const sharing = share?.active ?? picture !== null;
  const ready = link === 'connected' && shown && sharing && !covered;
  const waiting = presence === 'absent' && !reconnecting;
  const understands = (feature: Parameters<typeof desk.understands>[0]) =>
    customer?.features.includes(feature) ?? false;
  const there =
    customer?.platform === 'macos' ? 'macos' : customer?.platform === 'linux' ? 'linux' : 'windows';
  const complete = understands('input');
  const quality = qualityOf(stats);

  const typeMyClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      for (let at = 0; at < text.length; at += typedTextLimit) {
        room.act({ kind: 'text', text: text.slice(at, at + typedTextLimit) });
      }
    } catch {
      tell(t('Tu navegador no ha permitido leer el portapapeles.'), { bad: true });
    }
  };
  const keys = complete
    ? [
        {
          label: t('Escribir mi texto copiado'),
          onSelect: () => void typeMyClipboard(),
        },
        ...specialKeys(there, share?.source === 'display').map(
          ({ label, hint, key, modifiers }) => ({
            label,
            hint,
            onSelect: () => {
              room.act({ kind: 'press', key, modifiers });
              stage.current?.takeKeyboard();
            },
          }),
        ),
      ]
    : ['Enter', 'Tab', 'Escape', 'Backspace'].map((key) => ({
        label: key,
        onSelect: () => room.act({ kind: 'key', key }),
      }));

  const askForControl = () => {
    if (customer?.control) {
      desk.ask('control');
      return;
    }
    tell(
      t(
        '{peer} comparte desde el navegador. Para controlar su equipo necesita la aplicación de Lume.',
        {
          peer,
        },
      ),
      {
        action: {
          label: t('Enviarle cómo abrirla'),
          run: () => {
            chat.send(
              t(
                'Para que pueda ayudarte con el ratón y el teclado, abre esta sesión en la aplicación de Lume: {url}',
                { url: entry.joinUrl },
              ),
            );
            setPanel('chat');
          },
        },
      },
    );
  };

  const status = reconnecting
    ? t('Volviendo a conectar…')
    : waiting
      ? t('Esperando al cliente')
      : link === 'connected'
        ? ready
          ? t('En vivo')
          : sharing
            ? covered
              ? t('Imagen en pausa')
              : t('Conectado')
            : t('Sin pantalla compartida')
        : t('Conectando…');
  const badge: Partial<Record<Panel, number>> = {
    chat: unread,
    files: transfers.filter(({ direction, state }) => direction === 'in' && state === 'asking')
      .length,
  };
  const panelWords: Record<Panel, { label: string; icon: typeof Info }> = {
    chat: { label: t('Chat'), icon: MessageSquareText },
    files: { label: t('Archivos'), icon: FolderOpen },
    notes: { label: t('Notas'), icon: NotebookPen },
    info: { label: t('Datos'), icon: Info },
  };

  return (
    <div ref={root} className="room" data-panel={panel ?? undefined}>
      <header className="room-bar">
        {access.scope === 'account' && (
          <Link to="/dashboard" className="room-back" aria-label={t('Volver a las sesiones')}>
            <ArrowLeft size={18} aria-hidden />
          </Link>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold">
            {name ?? t('Sesión de asistencia')}{' '}
            <span className="font-mono text-sm font-medium tracking-wider text-ink-secondary">
              {code}
            </span>
          </h1>
          <div className="room-status" data-live={ready || undefined}>
            <span role="status">{status}</span>
            {/* A clock inside what is read aloud would be read aloud every second. */}
            {since !== null && <Elapsed since={since} />}
            {quality && link === 'connected' && (
              <span data-quality={quality}>{qualityWords[quality]()}</span>
            )}
            <span role="status">
              {customerTalks && (
                <span className="inline-flex items-center gap-1">
                  <Volume2 size={14} aria-hidden />
                  {t('{peer} tiene el micrófono abierto', { peer })}
                </span>
              )}
            </span>
          </div>
        </div>
        {access.scope === 'account' && (
          <HandOver
            session={entry.session}
            onDone={(to) => {
              setHandedTo(to);
              room.leave();
            }}
          >
            {recorded.status !== 'idle' && (
              <p>{t('Si sales, la grabación se para y se guarda en tus descargas.')}</p>
            )}
            {moving && <p>{t('Si sales, se corta el archivo que se está enviando.')}</p>}
          </HandOver>
        )}
        <button
          type="button"
          className="action-stop"
          onClick={() => {
            setEnding(null);
            setAsking(true);
          }}
        >
          <X size={16} aria-hidden />
          <span>{t('Finalizar')}</span>
        </button>
      </header>

      <section className="room-row" aria-label={t('Herramientas y paneles')}>
        <Toolbar
          ready={ready}
          permissions={permissions}
          recording={recorded}
          recordable={canRecord()}
          monitors={(share?.displays ?? []).map(({ id, title }) => ({
            label: title,
            checked: share?.display === id,
            onSelect: () => desk.askForDisplay(id),
          }))}
          keys={keys}
          microphone={talking}
          talks={understands('voice')}
          clipboard={understands('clipboard')}
          view={view}
          fullscreen={document.fullscreenEnabled ? fullscreen : null}
          onScreenKeyboard={touch ? () => stage.current?.takeKeyboard() : null}
          onControl={(on) => (on ? askForControl() : room.giveBack('control'))}
          onCapture={() => {
            if (permissions.capture === 'granted') {
              void takeCapture();
            } else if (permissions.capture === 'asked') {
              desk.stop('capture');
            } else {
              desk.ask('capture');
            }
          }}
          onRecord={(on) => (on ? desk.ask('record') : room.giveBack('record'))}
          onPause={(on) => (on ? recording.pause() : recording.resume())}
          onClipboard={(on) => (on ? desk.ask('clipboard') : room.giveBack('clipboard'))}
          onMicrophone={(on) => (on ? void microphone.talk() : microphone.hush())}
          onView={setView}
          onFullscreen={() => void toggleFullscreen()}
        />
        <div className="room-tabs" role="group" aria-label={t('Paneles')}>
          {panels.map((each) => (
            <Tool
              key={each}
              icon={panelWords[each].icon}
              label={panelWords[each].label}
              kept="middle"
              aria-expanded={panel === each}
              aria-controls="room-panel"
              aria-label={
                badge[each]
                  ? t('{panel}, {count} sin ver', {
                      panel: panelWords[each].label,
                      count: badge[each],
                    })
                  : undefined
              }
              data-badge={badge[each] || undefined}
              onClick={() => setPanel((current) => (current === each ? null : each))}
            />
          ))}
        </div>
      </section>

      <main
        className="room-stage"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          if (event.dataTransfer.files.length > 0) {
            files.offer(event.dataTransfer.files);
            setPanel('files');
          }
        }}
      >
        <Stage
          ref={stage}
          stream={sharing ? picture : null}
          visible={!covered}
          stale={reconnecting && sharing}
          control={
            permissions.control === 'granted' && link === 'connected'
              ? {
                  complete,
                  keyboards: {
                    here: onMac ? 'mac' : 'other',
                    there: there === 'macos' ? 'mac' : 'other',
                  },
                  act: room.act,
                  copy: (cut) => room.copy(cut),
                  paste: (text) => {
                    if (text && text.length > clipboardTextLimit) {
                      tell(t('El texto es demasiado largo para pegarlo. Envíalo como archivo.'), {
                        bad: true,
                      });
                      return;
                    }
                    room.paste(text);
                  },
                  sharesClipboard: () => desk.getState().permissions.clipboard === 'granted',
                }
              : null
          }
          asking={Object.values(permissions).includes('asked')}
          view={view}
          onViewChange={setView}
          onPoint={
            share?.source === 'camera' && understands('pointer')
              ? (place) => desk.point(place)
              : null
          }
          onPicture={setShown}
          peer={peer}
        >
          {waiting && (
            <div className="stage-cover stage-invitation">
              <Invitation code={code} joinUrl={entry.joinUrl} sender={entry.session.hostName} />
            </div>
          )}
          {!waiting && link !== 'connected' && !reconnecting && (
            <StageCover busy title={t('Conectando con {peer}…', { peer })} />
          )}
          {reconnecting && (
            <StageCover
              busy
              title={t('Se ha cortado la conexión con {peer}. Volviendo a conectar…', { peer })}
              detail={
                lostAt !== null && presence !== 'here'
                  ? t('No hace falta que hagas nada. La sesión sigue abierta.')
                  : undefined
              }
            />
          )}
          {link === 'connected' && !sharing && (
            <StageCover
              title={t('{peer} está en la sesión, sin compartir la pantalla.', { peer })}
              detail={t('Podéis escribiros por el chat mientras tanto.')}
            >
              {understands('reshare') && (
                <button
                  type="button"
                  className="action-primary"
                  disabled={askedToShare}
                  onClick={() => {
                    desk.askToShareAgain();
                    setAskedToShare(true);
                    setTimeout(() => setAskedToShare(false), 6_000);
                  }}
                >
                  {askedToShare ? t('Petición enviada') : t('Pedir que comparta')}
                </button>
              )}
            </StageCover>
          )}
          {link === 'connected' && sharing && covered && (
            <StageCover
              title={
                frame === 'secure'
                  ? t('El sistema le está preguntando algo a {peer}.', { peer })
                  : frame === 'paused'
                    ? t('La ventana compartida está tapada o minimizada.')
                    : t('Recuperando la imagen…')
              }
              detail={
                frame === 'secure'
                  ? t('Es una pantalla protegida. Volverás a ver el equipo cuando responda.')
                  : frame === 'paused'
                    ? t('Pídele a {peer} que la vuelva a poner delante.', { peer })
                    : undefined
              }
            />
          )}
          {link === 'connected' && sharing && !covered && !shown && (
            <StageCover busy title={t('Esperando la primera imagen…')} />
          )}
          {notice && (
            <div className="room-notice" role={notice.bad ? 'alert' : 'status'} key={notice.id}>
              <p>{notice.text}</p>
              {notice.action && (
                <button
                  type="button"
                  className="action-secondary"
                  onClick={() => {
                    setNotice(null);
                    notice.action?.run();
                  }}
                >
                  {notice.action.label}
                </button>
              )}
              <button
                type="button"
                className="room-notice-close"
                aria-label={t('Cerrar aviso')}
                onClick={() => setNotice(null)}
              >
                <X size={16} aria-hidden />
              </button>
            </div>
          )}
        </Stage>
      </main>

      <aside
        id="room-panel"
        className="room-panel"
        hidden={panel === null}
        aria-label={panel ? panelWords[panel].label : undefined}
      >
        {panel === 'chat' && <ChatPanel chat={chat} peer={peer} />}
        {panel === 'files' && <FilesPanel room={room} peer={peer} />}
        {panel === 'notes' && <NotesPanel notes={notes} />}
        {panel === 'info' && <InfoPanel room={room} detail={detail} />}
      </aside>
      {voice && customerTalks && <VoiceOutput stream={voice} />}

      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent>
          <DialogTitle>{t('¿Finalizar la sesión?')}</DialogTitle>
          <DialogDescription>
            {t('Termina para los dos y el código {code} deja de servir.', { code })}
          </DialogDescription>
          {ending === 'failed' && (
            <p role="alert" className="text-danger">
              {t('No se ha podido finalizar. Comprueba tu conexión y vuelve a intentarlo.')}
            </p>
          )}
          <DialogFooter>
            <button type="button" className="action-secondary" onClick={() => setAsking(false)}>
              {t('Seguir en la sesión')}
            </button>
            <button
              type="button"
              className="action-stop"
              disabled={ending === 'busy'}
              onClick={() => void finish()}
            >
              {ending === 'busy' ? t('Finalizando…') : t('Finalizar sesión')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => !open && blocker.reset?.()}
      >
        <DialogContent>
          <DialogTitle>{t('Hay algo a medias')}</DialogTitle>
          <DialogDescription>
            {recorded.status !== 'idle' &&
              t('Si sales, la grabación se para y se guarda en tus descargas.')}{' '}
            {moving && t('Si sales, se corta el archivo que se está enviando.')}
          </DialogDescription>
          <DialogFooter>
            <button type="button" className="action-secondary" onClick={() => blocker.reset?.()}>
              {t('Quedarme')}
            </button>
            <button type="button" className="action-stop" onClick={() => blocker.proceed?.()}>
              {t('Salir igualmente')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Whether this person is in the middle of writing something. */
function isWriting(): boolean {
  const { activeElement: active } = document;
  return (
    (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) &&
    active.value.trim() !== '' &&
    !active.classList.contains('stage-keyboard')
  );
}

function aboutFile({ direction, state, name: file }: Transfer, peer: string): string | null {
  if (direction === 'in') {
    return state === 'done'
      ? t('{peer} te ha enviado {file}.', { peer, file })
      : state === 'failed'
        ? t('No ha llegado entero {file}.', { file })
        : null;
  }
  switch (state) {
    case 'done':
      return t('{peer} ya tiene {file}.', { peer, file });
    case 'declined':
      return t('{peer} no ha aceptado {file}.', { peer, file });
    case 'failed':
      return t('No se ha podido enviar {file}.', { file });
    default:
      return null;
  }
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="tabular-nums" role="timer" aria-label={t('Tiempo de sesión')}>
      {formatClock((now - since) / 1000)}
    </span>
  );
}
