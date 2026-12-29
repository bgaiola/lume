import { type JoinSessionResponse, type SessionEventKind, type ShareSource } from '@lume/protocol';
import { ReceivedFiles, t } from '@lume/ui';
import {
  ChatLog,
  CustomerDesk,
  EventJournal,
  FileExchange,
  LumeClient,
  Microphone,
  Observable,
  type CustomerTools,
  type LumeDisconnectReason,
  type LumePeerState,
  type LumePresence,
  type ReportEvents,
  type Transfer,
} from '@lume/webrtc';

import { type Device } from './device';
import { chatMemory, forgetSession, rememberSeat } from './memory';
import { troubleWords, type Trouble } from './words';

import {
  isDesktop,
  openNativeFile,
  openNativeShare,
  setCompactWindow,
  shareDisplays,
  type FrameState,
  type NativeFile,
  type NativeShare,
  type NativeSource,
} from '@/lib/desktop-share';

/** What the customer is showing, in the words they chose it by. */
export interface Shown {
  source: ShareSource;
  /** Ready to be read: a monitor, a window by its name, the camera. */
  title: string;
  stream: MediaStream;
}

export interface CustomerState {
  link: LumePeerState;
  presence: LumePresence;
  ended: LumeDisconnectReason | null;
  shown: Shown | null;
  /** Of the chosen window or monitor, in the application. */
  frame: FrameState | null;
  voice: MediaStream | null;
  /** The technician has asked them to share, and they have not yet. */
  wanted: boolean;
  /** What could not be done, until something else can. */
  trouble: Trouble | null;
}

type CustomerHappenings = {
  /** Another technician attends them now. */
  relieved: undefined;
};

/** One visit of the customer to a session. */
export class CustomerSession extends Observable<CustomerState, CustomerHappenings> {
  readonly client: LumeClient;
  readonly desk: CustomerDesk;
  readonly chat: ChatLog;
  readonly files: FileExchange;
  readonly microphone: Microphone;
  /** Whether the two ever got to work together. */
  met = false;
  private readonly journal: EventJournal;
  private readonly received = new ReceivedFiles();
  private readonly nativeFiles = new Map<string, NativeFile>();
  private readonly code: string;
  private readonly token: string;
  private native: NativeShare | null = null;
  private stopWatching = (): void => undefined;

  constructor(joined: JoinSessionResponse, device: Device, report: ReportEvents) {
    super({
      link: 'idle',
      presence: 'absent',
      ended: null,
      shown: null,
      frame: null,
      voice: null,
      wanted: false,
      trouble: null,
    });
    const { code } = joined.session;
    this.code = code;
    this.token = joined.joinToken;
    rememberSeat(code, { token: joined.joinToken, inside: true });
    this.client = new LumeClient({
      signalingUrl: joined.signalingUrl,
      token: joined.joinToken,
      sessionCode: code,
      iceServers: joined.iceServers,
    });
    this.desk = new CustomerDesk({
      platform: device.platform,
      version: device.version,
      features: device.features,
    });
    this.chat = new ChatLog(chatMemory(code));
    this.journal = new EventJournal(report);
    this.files = new FileExchange({ openSink: (transfer) => this.openSink(transfer) });
    this.microphone = new Microphone({ send: (track) => this.client.setMicrophone(track) });
    this.listen();
  }

  enter(): void {
    this.client.connect();
  }

  /**
   * The technician sees at once that this person is gone. After `closing` the
   * page, coming back to it enters again without asking anything.
   */
  leave({ closing = false } = {}): void {
    if (this.getState().ended) {
      return;
    }
    rememberSeat(this.code, { token: this.token, inside: closing });
    this.stopShowing();
    this.journal.record('CUSTOMER_LEFT');
    this.client.disconnect('user');
  }

  /* ---- What is shown ---- */

  /** A screen, window or tab picked in the browser, or a camera. */
  async show(stream: MediaStream, source: ShareSource, title: string): Promise<void> {
    if (this.getState().ended) {
      stopTracks(stream);
      return;
    }
    this.clearPicture();
    const [track] = stream.getVideoTracks();
    // Also the browser's own button to stop sharing.
    const over = () => {
      if (this.getState().shown?.stream === stream) {
        this.stopShowing();
      }
    };
    track?.addEventListener('ended', over);
    this.stopWatching = () => track?.removeEventListener('ended', over);
    await this.announce({ stream, source, title }, null);
  }

  /** A monitor or a window, picked in the application. */
  async showNative(source: NativeSource, title: string): Promise<void> {
    let native: NativeShare;
    try {
      native = await openNativeShare(source);
    } catch (error) {
      this.complain(troubleWords(error) ?? { text: t('No se ha podido compartir.') });
      return;
    }
    const displays = source.kind === 'display' ? await shareDisplays().catch(() => []) : [];
    if (this.getState().ended) {
      native.stop();
      return;
    }
    this.clearPicture();
    this.native = native;
    const stopFrames = native.onFrameState((frame) => {
      this.update({ frame });
      this.desk.setFrame(frame);
    });
    const stopEnding = native.onEnded(() => {
      this.stopShowing();
      this.complain({
        text: t('Se ha perdido la imagen. Comprueba que el monitor o la ventana siguen ahí.'),
      });
    });
    this.stopWatching = () => {
      stopFrames();
      stopEnding();
      native.stop();
    };
    await this.announce({ stream: native.stream, source: source.kind, title }, native, displays);
    void setCompactWindow(true).catch(() => undefined);
  }

  complain(trouble: Trouble | null): void {
    this.update({ trouble });
  }

  stopShowing(): void {
    if (!this.getState().shown) {
      return;
    }
    this.clearPicture();
    this.desk.setShare(null);
    void this.client.setPicture(null);
    this.journal.record('SHARE_STOPPED');
    if (isDesktop) {
      void setCompactWindow(false).catch(() => undefined);
    }
  }

  private async announce(
    shown: Shown,
    native: NativeShare | null,
    displays: readonly { id: number; title: string }[] = [],
  ): Promise<void> {
    this.update({ shown, wanted: false, trouble: null });
    this.desk.setShare({
      source: shown.source,
      tools: native && this.toolsOf(native, displays),
      ...(native?.source.kind === 'display'
        ? {
            display: native.source.id,
            displays: displays.map(({ id, title }) => ({ id, title: title.slice(0, 80) })),
          }
        : {}),
    });
    if (native) {
      this.desk.setFrame(native.frameState);
    }
    this.journal.record('SHARE_STARTED', { source: shown.source });
    await this.client.setPicture(shown.stream, shown.source === 'camera' ? 'camera' : 'screen');
  }

  private toolsOf(
    native: NativeShare,
    displays: readonly { id: number; title: string }[],
  ): CustomerTools {
    return {
      allowControl: (id) => native.allowControl(id),
      revokeControl: () => native.revokeControl(),
      input: (id, input) => native.input(id, input),
      switchDisplay: async (id) => {
        await native.switchDisplay(id);
        const { shown } = this.getState();
        const title = displays.find((display) => display.id === id)?.title;
        if (shown && title && this.native === native) {
          this.update({ shown: { ...shown, title } });
        }
      },
      allowClipboard: (id) => native.allowClipboard(id),
      revokeClipboard: () => native.revokeClipboard(),
      readClipboard: (id) => native.readClipboard(id),
      writeClipboard: (id, text) => native.writeClipboard(id, text),
    };
  }

  private clearPicture(): void {
    this.stopWatching();
    this.stopWatching = () => undefined;
    this.native = null;
    const { shown } = this.getState();
    if (shown) {
      stopTracks(shown.stream);
      this.update({ shown: null, frame: null });
    }
  }

  /* ---- Files ---- */

  private async openSink(transfer: Transfer) {
    if (!isDesktop) {
      return this.received.openSink(transfer);
    }
    const file = await openNativeFile(transfer.name, transfer.size);
    this.nativeFiles.set(transfer.id, file);
    return file;
  }

  /** Save it, or show where the application has already saved it. */
  async keep(transfer: Transfer): Promise<void> {
    const file = this.nativeFiles.get(transfer.id);
    if (file) {
      await file.reveal();
    } else {
      this.received.save(transfer);
    }
  }

  private listen(): void {
    const { client, desk, chat, files, journal, microphone } = this;
    // Another technician may come, and nobody should be heard without knowing it.
    const hushWhenAlone = () => {
      if (client.alone && microphone.open) {
        microphone.hush();
      }
    };
    client.on('stateChange', ({ state }) => {
      this.met ||= state === 'connected';
      this.update({ link: state });
      hushWhenAlone();
    });
    let attending: string | null = null;
    client.on('presence', ({ presence, visit }) => {
      this.update({ presence });
      hushWhenAlone();
      if (presence === 'here') {
        if (attending && visit !== attending) {
          this.emit('relieved', undefined);
        }
        attending = visit;
      }
    });
    client.on('assistance', (peer) => {
      desk.attach(peer);
      chat.attach(peer);
      peer.channel.addEventListener('open', () => {
        // Whoever has just arrived does not know yet that the microphone is on.
        if (microphone.live) {
          desk.setTalking(true);
        }
      });
    });
    client.on('files', (peer) => files.attach(peer));
    client.on('voice', ({ stream }) => this.update({ voice: stream }));
    client.on('disconnect', ({ reason }) => {
      microphone.hush();
      this.stopShowing();
      desk.detach();
      chat.detach();
      files.detach();
      journal.close();
      if (reason === 'ended' || reason === 'expired') {
        forgetSession(this.code);
      }
      this.update({ ended: reason, voice: null });
    });
    const record =
      (ending: 'ALLOWED' | 'DENIED' | 'ENDED') =>
      ({ kind }: { kind: string }) => {
        const event = `${kind.toUpperCase()}_${ending}`;
        if (recorded.has(event)) {
          journal.record(event as (typeof permissionEvents)[number]);
        }
      };
    desk.on('allowed', record('ALLOWED'));
    desk.on('denied', record('DENIED'));
    desk.on('ended', record('ENDED'));
    desk.on('allowed', () => this.complain(null));
    desk.on('reshare', () => this.update({ wanted: true }));
    desk.on('trouble', ({ error }) => {
      const trouble = troubleWords(error);
      if (trouble) {
        this.complain(trouble);
      }
    });
    microphone.on('started', () => {
      desk.setTalking(true);
      journal.record('VOICE_STARTED');
    });
    microphone.on('stopped', () => {
      desk.setTalking(false);
      journal.record('VOICE_ENDED');
    });
    files.on('finished', ({ direction, state, name, size }) => {
      if (direction === 'in' && state === 'done') {
        journal.record('FILE_TO_CUSTOMER', { fileName: name.slice(0, 200), fileSize: size });
      }
    });
  }
}

/** Every permission leaves a trace, and only this device can tell it for sure. */
const permissionEvents = [
  'CONTROL_ALLOWED',
  'CONTROL_DENIED',
  'CONTROL_ENDED',
  'CAPTURE_ALLOWED',
  'CAPTURE_DENIED',
  'RECORD_ALLOWED',
  'RECORD_DENIED',
  'RECORD_ENDED',
  'DISPLAY_ALLOWED',
  'DISPLAY_DENIED',
  'CLIPBOARD_ALLOWED',
  'CLIPBOARD_DENIED',
  'CLIPBOARD_ENDED',
] as const satisfies readonly SessionEventKind[];
const recorded = new Set<string>(permissionEvents);

const stopTracks = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());
