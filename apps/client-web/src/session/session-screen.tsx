import { type SessionInfoResponse } from '@lume/protocol';
import { ChatPanel, FileList, rich, t, useObservable, VoiceOutput } from '@lume/ui';
import { Camera, FilePlus, LogOut, Mic, MicOff, Monitor, MonitorX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { chime, unattended } from './attention';
import { CameraView } from './camera-view';
import { type CustomerSession, type CustomerState } from './customer-session';
import { type Device } from './device';
import { Page } from './page';
import { PermissionQuestion } from './permission-question';
import { pickCamera, pickScreen, type Picked } from './pick';
import { SourcePicker, type Choice } from './source-picker';
import { Code, downloadFor } from './welcome-screen';
import { permissions } from './words';

import { isDesktop, restartElevated } from '@/lib/desktop-share';

function connectionWords({ link, presence }: CustomerState, technician: string): string {
  switch (link) {
    case 'idle':
    case 'signaling-connecting':
      return t('Entrando en la sesión…');
    case 'awaiting-peer':
      return presence === 'away'
        ? t('{technician} se ha quedado sin conexión. Volverá enseguida.', { technician })
        : presence === 'changing'
          ? t('{technician} te pasa con otra persona. Espera un momento.', { technician })
          : t('Esperando a {technician}', { technician });
    case 'negotiating':
      return t('Conectando con {technician}…', { technician });
    case 'connected':
      return t('Conectado con {technician}', { technician });
    case 'reconnecting':
      return t('Se ha cortado la conexión. Volviendo…');
    case 'closed':
      return t('Saliendo…');
  }
}

/** The session as the customer lives it: what is seen, what is allowed, and how to stop it. */
export function SessionScreen({
  session,
  info,
  device,
  onMove,
}: {
  session: CustomerSession;
  info: SessionInfoResponse;
  device: Device;
  /** They go on with the application. */
  onMove: () => void;
}): JSX.Element {
  const state = useObservable(session);
  const { desk, chat, files, microphone } = session;
  const { active, technicianTalks, question } = useObservable(desk);
  const { status: talking } = useObservable(microphone);
  const technician = info.hostName;
  const connected = state.link === 'connected';

  const asked = question?.id;
  useEffect(() => {
    if (asked && unattended()) {
      chime();
    }
  }, [asked]);

  return (
    <Page
      aside={
        <span className="flex items-center gap-4">
          <Code code={info.code} />
          <button type="button" className="action-stop" onClick={() => session.leave()}>
            <LogOut size={17} aria-hidden />
            {t('Salir')}
          </button>
        </span>
      }
    >
      <main className="frame visit">
        <section className="visit-now">
          <div role="status">
            <h1 className="text-xl font-semibold [overflow-wrap:anywhere]">
              {connectionWords(state, technician)}
            </h1>
          </div>
          <PermissionQuestion desk={desk} technician={technician} />
          <Sharing session={session} state={state} device={device} technician={technician} />
          {active.length > 0 && (
            <ul className="allowed" aria-label={t('Lo que has permitido')}>
              {active.map((kind) => (
                <li key={kind}>
                  <span>{permissions[kind].active()}</span>
                  <button type="button" className="action-stop" onClick={() => desk.stop(kind)}>
                    {permissions[kind].stop()}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {state.trouble && (
            <div role="alert" className="trouble">
              <p>{state.trouble.text}</p>
              {state.trouble.elevate && isDesktop && device.platform === 'windows' && (
                <button
                  type="button"
                  className="action-secondary"
                  onClick={() =>
                    void restartElevated(info.code).catch(() =>
                      session.complain({
                        text: t('No se ha reabierto. Windows necesita que aceptes su aviso.'),
                        elevate: true,
                      }),
                    )
                  }
                >
                  {t('Reabrir como administrador')}
                </button>
              )}
            </div>
          )}
          {(connected || microphone.open) && device.features.includes('voice') && (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                className={talking === 'on' ? 'action-stop' : 'action-secondary'}
                disabled={talking === 'asking'}
                onClick={() => (talking === 'on' ? microphone.hush() : void microphone.talk())}
              >
                {talking === 'on' ? (
                  <Mic size={17} aria-hidden />
                ) : (
                  <MicOff size={17} aria-hidden />
                )}
                {talking === 'on' ? t('Cerrar el micrófono') : t('Hablar')}
              </button>
              <span className="text-sm text-ink-secondary" role="status">
                {talking === 'on'
                  ? t('Tu micrófono está abierto.')
                  : talking === 'blocked'
                    ? t('No se ha podido abrir el micrófono. Revisa su permiso.')
                    : technicianTalks
                      ? t('{technician} te está hablando.', { technician })
                      : ''}
              </span>
            </div>
          )}
          {!isDesktop && device.screen && (
            <p className="text-sm text-ink-secondary">
              {rich(
                '¿Tienen que usar tu ratón y tu teclado? Hace falta la aplicación: {open} o {download}.',
                {
                  open: (
                    <a
                      className="underline"
                      href={`lume://${info.code}`}
                      onClick={() => setTimeout(onMove, 1_000)}
                    >
                      {t('sigue en ella')}
                    </a>
                  ),
                  download: (
                    <a className="underline" href={downloadFor()} target="_blank" rel="noreferrer">
                      {t('descárgala')}
                    </a>
                  ),
                },
              )}
            </p>
          )}
        </section>
        <Talk session={session} technician={technician} chat={chat} files={files} />
      </main>
      {state.voice && technicianTalks && <VoiceOutput stream={state.voice} />}
    </Page>
  );
}

/* -------------------------------------------------------------------------- */
/*  What is being shown                                                        */
/* -------------------------------------------------------------------------- */

const frameWords = {
  paused: () => t('Esa ventana está tapada o minimizada. Ponla delante para que se vea.'),
  secure: () =>
    t(
      'Tu equipo te está preguntando algo en su pantalla protegida. Contesta tú: a distancia no se puede.',
    ),
  recovering: () => t('Recuperando la imagen…'),
};

function Sharing({
  session,
  state: { shown, frame, link, wanted },
  device,
  technician,
}: {
  session: CustomerSession;
  state: CustomerState;
  device: Device;
  technician: string;
}) {
  const { pointer } = useObservable(session.desk);
  const [choosing, setChoosing] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);

  const show = async (pick: () => Promise<Picked | null>) => {
    try {
      const picked = await pick();
      if (picked) {
        await session.show(picked.stream, picked.source, picked.title);
      }
    } catch (problem) {
      session.complain({ text: problem instanceof Error ? problem.message : String(problem) });
    }
  };
  const showNative = async () => {
    if (choice) {
      setChoosing(false);
      await session.showNative(choice.source, choice.title);
    }
  };
  const share = () => (isDesktop ? setChoosing(true) : void show(pickScreen));

  return (
    <section className="sharing" data-on={shown !== null} aria-label={t('Lo que compartes')}>
      {shown ? (
        <>
          <p className="[overflow-wrap:anywhere]">
            {rich(link === 'connected' ? '{technician} está viendo: {what}' : 'Compartes: {what}', {
              technician,
              what: <strong>{shown.title}</strong>,
            })}
          </p>
          {frame && frame !== 'visible' && (
            <p role="status" className="font-medium">
              {frameWords[frame]()}
            </p>
          )}
          {shown.source === 'camera' && <CameraView stream={shown.stream} pointer={pointer} />}
        </>
      ) : (
        <p>
          {wanted
            ? t('{technician} te pide que compartas la pantalla.', { technician })
            : t('Ahora mismo no compartes nada.')}
        </p>
      )}
      {choosing && <SourcePicker value={choice} onChange={setChoice} />}
      <div className="flex flex-wrap gap-2">
        {shown && !choosing && (
          <button type="button" className="action-stop" onClick={() => session.stopShowing()}>
            <MonitorX size={17} aria-hidden />
            {t('Dejar de compartir')}
          </button>
        )}
        {choosing ? (
          <>
            <button
              type="button"
              className="action-primary"
              disabled={!choice}
              onClick={() => void showNative()}
            >
              {t('Compartir')}
            </button>
            <button type="button" className="action-secondary" onClick={() => setChoosing(false)}>
              {t('Cancelar')}
            </button>
          </>
        ) : (
          <>
            {device.screen && (
              <button
                type="button"
                className={shown ? 'action-secondary' : 'action-primary'}
                onClick={share}
              >
                <Monitor size={17} aria-hidden />
                {shown ? t('Compartir otra cosa') : t('Compartir pantalla')}
              </button>
            )}
            {device.camera && shown?.source !== 'camera' && (
              <button
                type="button"
                className="action-primary"
                onClick={() => void show(pickCamera)}
              >
                <Camera size={17} aria-hidden />
                {t('Enseñar con la cámara')}
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*  Conversation and files                                                     */
/* -------------------------------------------------------------------------- */

function Talk({
  session,
  technician,
  chat,
  files,
}: {
  session: CustomerSession;
  technician: string;
  chat: CustomerSession['chat'];
  files: CustomerSession['files'];
}) {
  const [tab, setTab] = useState<'chat' | 'files'>('chat');
  const { entries } = useObservable(chat);
  const { available, transfers } = useObservable(files);
  const [seen, setSeen] = useState(entries.length);
  const picker = useRef<HTMLInputElement>(null);
  const [away, setAway] = useState(unattended);

  useEffect(() => {
    const look = () => setAway(unattended());
    const undo = [
      chat.on('message', () => {
        if (unattended()) {
          chime();
        }
      }),
      files.on('offered', () => {
        // It waits for an answer, just like a permission.
        setTab('files');
        if (unattended()) {
          chime();
        }
      }),
      files.on('finished', (transfer) => {
        // They have already said yes to it. In the application it is already saved.
        if (!isDesktop && transfer.direction === 'in' && transfer.state === 'done') {
          void session.keep(transfer);
        }
      }),
    ];
    window.addEventListener('focus', look);
    window.addEventListener('blur', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      undo.forEach((stop) => stop());
      window.removeEventListener('focus', look);
      window.removeEventListener('blur', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, [chat, files, session]);

  const reading = tab === 'chat' && !away;
  useEffect(() => {
    if (reading) {
      setSeen(entries.length);
    }
  }, [reading, entries.length]);
  const unread = reading ? 0 : entries.slice(seen).filter(({ mine }) => !mine).length;
  useEffect(() => {
    document.title = `${unread > 0 ? `(${unread}) ` : ''}Lume · ${t('Asistencia remota')}`;
  }, [unread]);

  return (
    <section
      className="visit-talk"
      aria-label={t('Chat y archivos')}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
        }
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length > 0) {
          event.preventDefault();
          setTab('files');
          files.offer(event.dataTransfer.files);
        }
      }}
    >
      <div className="tabs" role="group" aria-label={t('Paneles')}>
        <button type="button" aria-pressed={tab === 'chat'} onClick={() => setTab('chat')}>
          {t('Chat')}
          {unread > 0 && (
            <span className="count">
              {unread}
              <span className="sr-only"> {t('sin leer')}</span>
            </span>
          )}
        </button>
        <button type="button" aria-pressed={tab === 'files'} onClick={() => setTab('files')}>
          {t('Archivos')}
          {transfers.some(({ state, direction }) => state === 'asking' && direction === 'in') && (
            <span className="count">1</span>
          )}
        </button>
      </div>
      {tab === 'chat' ? (
        <ChatPanel chat={chat} peer={technician} links={!isDesktop} />
      ) : (
        <div className="visit-files">
          <button
            type="button"
            className="action-secondary"
            disabled={!available}
            onClick={() => picker.current?.click()}
          >
            <FilePlus size={17} aria-hidden />
            {t('Enviar un archivo')}
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              files.offer(event.target.files ?? []);
              event.target.value = '';
            }}
          />
          {!available && (
            <p className="text-sm text-ink-secondary">
              {t('Podrás enviar archivos cuando estés en contacto con {technician}.', {
                technician,
              })}
            </p>
          )}
          <FileList
            files={files}
            keepLabel={isDesktop ? t('Abrir la carpeta') : t('Guardar otra vez')}
            onKeep={(transfer) => void session.keep(transfer)}
          />
        </div>
      )}
    </section>
  );
}
