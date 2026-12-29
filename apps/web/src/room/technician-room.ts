import {
  assistanceFeatures,
  type AssistanceKind,
  type HostTokenResponse,
  type ManualInput,
} from '@lume/protocol';
import { ReceivedFiles, saveFile } from '@lume/ui';
import {
  ChatLog,
  emptyStats,
  EventJournal,
  FileExchange,
  LumeHost,
  Microphone,
  Observable,
  StatsReader,
  TechnicianDesk,
  type ConnectionStats,
  type LumeDisconnectReason,
  type LumePeerState,
  type LumePresence,
  type ReportEvents,
  type Transfer,
} from '@lume/webrtc';

import { takeName } from './capture';
import { Recording } from './recording';

/**
 * Taken without asking, all together. They stay inside the browser until the
 * technician saves them. From there on, and for anything that could start a
 * program, the technician decides.
 */
const quietBytes = 100 * 1024 * 1024;
const quietFiles = 20;
const statsEveryMs = 2_000;
/** What was saved while leaving may still be on its way to the downloads. */
const savingMs = 2 * 60_000;

/** A capture or a recording made in this session. */
export interface Take {
  id: string;
  name: string;
  file: Blob;
}

export interface RoomState {
  link: LumePeerState;
  presence: LumePresence;
  /** Why it is over. Null while it is not. */
  ended: LumeDisconnectReason | null;
  picture: MediaStream | null;
  voice: MediaStream | null;
  /** When the two first got to work together. */
  since: number | null;
  /** When the connection was last lost, while it is. */
  lostAt: number | null;
  stats: ConnectionStats;
  takes: readonly Take[];
}

type RoomHappenings = {
  /** Their microphone was closed for them, because there is nobody to hear it. */
  hushed: undefined;
};

/** One visit of the technician to a session: everything alive while the page is open. */
export class TechnicianRoom extends Observable<RoomState, RoomHappenings> {
  readonly desk = new TechnicianDesk([...assistanceFeatures]);
  readonly chat: ChatLog;
  readonly received = new ReceivedFiles();
  readonly files: FileExchange;
  readonly recording = new Recording();
  readonly microphone: Microphone;
  private readonly host: LumeHost;
  private readonly journal: EventJournal;
  private readonly statsReader = new StatsReader();
  private statsTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    { session, hostToken, iceServers, signalingUrl }: HostTokenResponse,
    report: ReportEvents,
  ) {
    super({
      link: 'idle',
      presence: 'absent',
      ended: null,
      picture: null,
      voice: null,
      since: null,
      lostAt: null,
      stats: emptyStats,
      takes: [],
    });
    this.host = new LumeHost({
      signalingUrl,
      token: hostToken,
      sessionCode: session.code,
      iceServers,
    });
    this.journal = new EventJournal(report);
    this.chat = new ChatLog(memoryFor(session.code));
    this.files = new FileExchange({
      openSink: this.received.openSink,
      acceptAlone: (offered) => this.takesQuietly(offered),
    });
    this.microphone = new Microphone({ send: (track) => this.host.setMicrophone(track) });
    this.listen(session.code);
  }

  enter(): void {
    this.host.connect();
    this.statsTimer = setInterval(() => void this.readStats(), statsEveryMs);
  }

  /**
   * The technician goes away. The session stays open for coming back, and what
   * was being recorded still ends in the downloads.
   */
  leave(): void {
    this.recording.stop();
    this.close();
    this.journal.close();
    this.host.disconnect('user');
  }

  /** The service has ended the session. There is no need to wait for the news. */
  over(): void {
    this.host.disconnect('ended');
  }

  /** Nobody can reach any more what this visit kept in the browser. */
  discard(): void {
    setTimeout(() => {
      this.received.discard();
      this.recording.discard();
    }, savingMs);
  }

  /** What the customer sees and hears stops, and so does everything allowed. */
  private close(): void {
    clearInterval(this.statsTimer);
    this.microphone.hush();
    this.desk.detach();
    this.chat.detach();
    this.files.detach();
  }

  /** Answers whether it left. */
  readonly act = (input: ManualInput): boolean => this.desk.act(input);

  /** Copies there, and brings what was copied when the clipboard is shared. */
  copy(cut: boolean): boolean {
    return this.desk.act({ kind: 'press', key: cut ? 'x' : 'c', modifiers: [this.mainKey] }, null);
  }

  /** A text is put on the customer's clipboard first. */
  paste(text: string | null): boolean {
    return this.desk.act({ kind: 'press', key: 'v', modifiers: [this.mainKey] }, text ?? undefined);
  }

  /** The key for shortcuts on the customer's computer. */
  private get mainKey(): 'control' | 'meta' {
    return this.desk.getState().customer?.platform === 'macos' ? 'meta' : 'control';
  }

  /** Give a permission back. */
  giveBack(kind: AssistanceKind): void {
    if (kind === 'record') {
      this.recording.stop();
    }
    this.desk.stop(kind);
  }

  /** To the downloads, and at hand while the page is open. */
  keep(file: Blob, name: string): void {
    this.update({ takes: [...this.getState().takes, { id: crypto.randomUUID(), name, file }] });
    saveFile(file, name);
  }

  private takesQuietly({ size, risky }: Transfer): boolean {
    const received = this.files.getState().transfers.filter(({ direction }) => direction === 'in');
    const kept = received.filter(({ state }) => state === 'done' || state === 'moving');
    const bytes = kept.reduce((total, transfer) => total + transfer.size, size);
    return !risky && bytes <= quietBytes && received.length < quietFiles;
  }

  private listen(sessionCode: string): void {
    const { host, desk, chat, files, journal, recording, microphone } = this;
    host.on('stateChange', ({ state }) => {
      const working = state === 'connected';
      desk.setConnected(working);
      const { since, lostAt } = this.getState();
      this.update({
        link: state,
        since: since ?? (working ? Date.now() : null),
        lostAt: state === 'reconnecting' ? (lostAt ?? Date.now()) : null,
        ...(working ? {} : { stats: emptyStats }),
      });
      this.hushWhenAlone();
    });
    host.on('presence', ({ presence }) => {
      this.update({ presence });
      this.hushWhenAlone();
    });
    host.on('assistance', (peer) => {
      desk.attach(peer);
      chat.attach(peer);
    });
    host.on('files', (peer) => files.attach(peer));
    host.on('picture', ({ stream }) => this.update({ picture: stream }));
    host.on('voice', ({ stream }) => this.update({ voice: stream }));
    host.on('disconnect', ({ reason }) => {
      recording.stop();
      this.close();
      journal.close();
      if (reason === 'ended' || reason === 'expired') {
        sessionStorage.removeItem(chatKey(sessionCode));
      }
      this.update({ ended: reason });
    });

    recording.on('saved', ({ file, extension, part }) =>
      this.keep(file, takeName(sessionCode, extension, new Date(), part)),
    );
    // The permission to record and the recording end together, whichever is first.
    desk.on('ended', ({ kind }) => {
      if (kind === 'record') {
        recording.stop();
      }
    });
    recording.on('over', () => desk.stop('record'));
    microphone.on('started', () => {
      desk.setTalking(true);
      journal.record('VOICE_STARTED');
    });
    microphone.on('stopped', () => {
      desk.setTalking(false);
      journal.record('VOICE_ENDED');
    });
    let greeted = false;
    desk.subscribe(() => {
      const present = desk.getState().customer !== null;
      if (present && !greeted && microphone.live) {
        // Somebody new, or back from a cut, does not know yet that the microphone is on.
        desk.setTalking(true);
      }
      greeted = present;
    });
    files.on('finished', ({ direction, state, name, size }) => {
      if (direction === 'in' && state === 'done') {
        journal.record('FILE_TO_TECHNICIAN', { fileName: name.slice(0, 200), fileSize: size });
      }
    });
  }

  /** Somebody may come later, and nobody should be heard without knowing it. */
  private hushWhenAlone(): void {
    if (this.host.alone && this.microphone.open) {
      this.microphone.hush();
      this.emit('hushed', undefined);
    }
  }

  private async readStats(): Promise<void> {
    const pc = this.host.peerConnection;
    if (pc?.connectionState !== 'connected') {
      return;
    }
    try {
      const stats = await this.statsReader.read(pc);
      if (this.host.peerConnection === pc) {
        this.update({ stats });
      }
    } catch {
      // The connection closed while it was being read.
    }
  }
}

const chatKey = (code: string) => `lume-chat-${code}`;

/** The conversation survives reloading the page, and nothing else keeps it. */
function memoryFor(code: string) {
  const key = chatKey(code);
  return {
    load: () => sessionStorage.getItem(key),
    save: (text: string) => sessionStorage.setItem(key, text),
  };
}
