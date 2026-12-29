import {
  assistanceKind,
  needsInputFeature,
  readAssistance,
  type AssistanceFeature,
  type AssistanceKind,
  type AssistanceMessage,
  type CaptureFrameState,
  type ManualInput,
} from '@lume/protocol';

import { Observable } from './observable';
import { type PeerChannel } from './peer-session';

type Ready = Extract<AssistanceMessage, { type: 'ready' }>;
type Share = Extract<AssistanceMessage, { type: 'share' }>;

export type Permission = 'none' | 'asked' | 'granted';

export interface TechnicianDeskState {
  /** What the customer's side says it can do. Null until it has said so. */
  customer: {
    control: boolean;
    features: readonly AssistanceFeature[];
    platform: NonNullable<Ready['platform']> | null;
    version: string | null;
  } | null;
  /** What they are showing. Null when their version of Lume does not tell. */
  share: Omit<Share, 'type'> | null;
  frame: CaptureFrameState | null;
  permissions: Readonly<Record<AssistanceKind, Permission>>;
  /** Whether the customer has their microphone on. */
  customerTalks: boolean;
}

type TechnicianHappenings = {
  granted: { kind: AssistanceKind };
  denied: { kind: AssistanceKind };
  /** A permission that was in use is over. */
  ended: { kind: AssistanceKind; by: 'customer' | 'technician' | 'cut' };
  clipboard: { text: string };
  /** The customer's computer did not accept an action. Control goes on. */
  refused: { reason: 'elevated' | 'application' };
};

const none = Object.fromEntries(assistanceKind.options.map((kind) => [kind, 'none'])) as Record<
  AssistanceKind,
  Permission
>;

const nothing: TechnicianDeskState = {
  customer: null,
  share: null,
  frame: null,
  permissions: none,
  customerTalks: false,
};

/** Beyond these, messages are piling up and the technician is not seeing the result. */
const motionLimitBytes = 8 * 1024;
const actionLimitBytes = 64 * 1024;

/**
 * The technician's side of the permissions.
 *
 * It asks, and acts only with what has been granted. The customer's side
 * enforces the same rules: this one exists so that the interface never offers
 * something that will be refused.
 */
export class TechnicianDesk extends Observable<TechnicianDeskState, TechnicianHappenings> {
  private channel: RTCDataChannel | null = null;
  private unlisten = (): void => undefined;
  private readonly ids = new Map<AssistanceKind, string>();
  private connected = false;

  constructor(private readonly features: readonly AssistanceFeature[]) {
    super(nothing);
  }

  attach({ channel }: PeerChannel): void {
    this.detach();
    this.channel = channel;
    const greet = () => this.send({ type: 'hello', features: [...this.features] });
    const receive = ({ data }: MessageEvent) => {
      const message = readAssistance(data);
      if (message) {
        this.receive(message);
      }
    };
    const close = () => this.detach();
    channel.addEventListener('open', greet);
    channel.addEventListener('message', receive);
    channel.addEventListener('close', close);
    this.unlisten = () => {
      channel.removeEventListener('open', greet);
      channel.removeEventListener('message', receive);
      channel.removeEventListener('close', close);
    };
    if (channel.readyState === 'open') {
      greet();
    }
  }

  /** Every permission belongs to one connection, and is over with it. */
  detach(): void {
    if (!this.channel) {
      return;
    }
    this.unlisten();
    this.unlisten = () => undefined;
    this.channel = null;
    const { permissions } = this.getState();
    this.ids.clear();
    this.update(nothing);
    for (const kind of assistanceKind.options) {
      if (permissions[kind] === 'granted') {
        this.emit('ended', { kind, by: 'cut' });
      }
    }
  }

  /**
   * Whether the direct connection is working at this moment. While it is not,
   * no action leaves: it would arrive later, on a screen that has changed.
   */
  setConnected(connected: boolean): void {
    this.connected = connected;
  }

  understands(feature: AssistanceFeature): boolean {
    return this.getState().customer?.features.includes(feature) ?? false;
  }

  /** Ask the customer. Does nothing when it was already asked or granted. */
  ask(kind: Exclude<AssistanceKind, 'display'>): void {
    if (this.getState().permissions[kind] === 'none') {
      this.request(kind);
    }
  }

  /** Ask to see another monitor. One already allowed changes without asking again. */
  askForDisplay(display: number): void {
    if (this.understands('displays')) {
      this.request('display', display);
    }
  }

  /** Give a permission back, or withdraw the question. */
  stop(kind: AssistanceKind): void {
    const id = this.ids.get(kind);
    if (id) {
      this.send({ type: 'stop', kind, id });
      this.finish(kind, 'technician');
    }
  }

  /** Returns whether it was sent. */
  act(input: ManualInput): boolean {
    const { channel } = this;
    const { permissions, frame } = this.getState();
    const id = this.ids.get('control');
    const letsGo = input.kind === 'up';
    if (
      !channel ||
      !id ||
      permissions.control !== 'granted' ||
      (needsInputFeature(input) && !this.understands('input')) ||
      (!letsGo && (!this.connected || (frame !== null && frame !== 'visible')))
    ) {
      return false;
    }
    const isMotion = input.kind === 'move' || input.kind === 'wheel';
    if (!letsGo && channel.bufferedAmount > (isMotion ? motionLimitBytes : actionLimitBytes)) {
      return false;
    }
    this.send({ type: 'input', id, input, at: Math.round(performance.now()) });
    return true;
  }

  sendClipboard(text: string): void {
    const id = this.ids.get('clipboard');
    if (id && this.getState().permissions.clipboard === 'granted') {
      this.send({ type: 'clipboard', id, text });
    }
  }

  /** The answer arrives as `clipboard`. */
  readClipboard(): void {
    const id = this.ids.get('clipboard');
    if (id && this.getState().permissions.clipboard === 'granted') {
      this.send({ type: 'clipboard-read', id });
    }
  }

  /** Ask the customer to choose again what they show. */
  askToShareAgain(): void {
    if (this.understands('reshare')) {
      this.send({ type: 'reshare' });
    }
  }

  /** Show the customer where to look, on what their camera is showing. */
  point(place: { x: number; y: number } | null): void {
    if (this.understands('pointer') && (this.channel?.bufferedAmount ?? 0) < motionLimitBytes) {
      this.send({ type: 'pointer', x: place?.x ?? null, y: place?.y ?? null });
    }
  }

  setTalking(on: boolean): void {
    if (this.understands('voice')) {
      this.send({ type: 'voice', on });
    }
  }

  private request(kind: AssistanceKind, display?: number): void {
    if (!this.getState().customer) {
      return;
    }
    const id = crypto.randomUUID();
    this.ids.set(kind, id);
    this.setPermission(kind, 'asked');
    this.send({ type: 'request', kind, id, ...(display === undefined ? {} : { display }) });
  }

  private receive(message: AssistanceMessage): void {
    switch (message.type) {
      case 'ready':
        this.update({
          customer: {
            control: message.control,
            features: message.features ?? [],
            platform: message.platform ?? null,
            version: message.version ?? null,
          },
        });
        break;
      case 'share': {
        const { active, source, display, displays } = message;
        this.update({ share: { active, source, display, displays } });
        break;
      }
      case 'frame':
        this.update({ frame: message.state });
        break;
      case 'decision':
        this.decided(message);
        break;
      case 'stop':
        if (this.ids.get(message.kind) === message.id) {
          this.finish(message.kind, 'customer');
        }
        break;
      case 'clipboard':
        if (
          this.ids.get('clipboard') === message.id &&
          this.getState().permissions.clipboard === 'granted'
        ) {
          this.emit('clipboard', { text: message.text });
        }
        break;
      case 'refused':
        this.emit('refused', { reason: message.reason });
        break;
      case 'voice':
        this.update({ customerTalks: message.on });
        break;
      default:
        break;
    }
  }

  private decided({ kind, id, allow }: Extract<AssistanceMessage, { type: 'decision' }>): void {
    if (this.ids.get(kind) !== id || this.getState().permissions[kind] !== 'asked') {
      return;
    }
    if (!allow || kind === 'display') {
      // Seeing another monitor is done once granted. There is nothing to give back.
      this.ids.delete(kind);
      this.setPermission(kind, 'none');
    } else {
      this.setPermission(kind, 'granted');
    }
    this.emit(allow ? 'granted' : 'denied', { kind });
  }

  private finish(kind: AssistanceKind, by: 'customer' | 'technician'): void {
    const before = this.getState().permissions[kind];
    this.ids.delete(kind);
    this.setPermission(kind, 'none');
    if (before === 'granted') {
      this.emit('ended', { kind, by });
    } else if (by === 'customer') {
      this.emit('denied', { kind });
    }
  }

  private setPermission(kind: AssistanceKind, permission: Permission): void {
    this.update({ permissions: { ...this.getState().permissions, [kind]: permission } });
  }

  private send(message: AssistanceMessage): void {
    if (this.channel?.readyState === 'open') {
      this.channel.send(JSON.stringify(message));
    }
  }
}
