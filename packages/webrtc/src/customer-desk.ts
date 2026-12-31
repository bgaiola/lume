import {
  assistanceKind,
  readAssistance,
  type ActionRefusal,
  type AssistanceFeature,
  type AssistanceKind,
  type AssistanceMessage,
  type CaptureFrameState,
  type ClipboardFailure,
  type DisplayChoice,
  type ManualInput,
  type ShareSource,
} from '@lume/protocol';

import { follow, pack } from './channel';
import { Observable } from './observable';
import { type PeerChannel } from './peer-session';
import { Quota } from './quota';

type Ready = Extract<AssistanceMessage, { type: 'ready' }>;
type Input = Extract<AssistanceMessage, { type: 'input' }>;

/** What this computer lets Lume do. A browser tab offers none of it. */
export interface CustomerTools {
  allowControl(id: string): Promise<void>;
  revokeControl(): Promise<void>;
  input(id: string, input: ManualInput): Promise<void>;
  switchDisplay(display: number): Promise<void>;
  allowClipboard(id: string): Promise<void>;
  revokeClipboard(): Promise<void>;
  readClipboard(id: string): Promise<string>;
  writeClipboard(id: string, text: string): Promise<void>;
}

/** What is being shown, and what can be done with it. */
export interface CustomerShare {
  source: ShareSource;
  tools: CustomerTools | null;
  /** For a monitor: the one on screen, and the others that could be. */
  display?: number;
  displays?: readonly DisplayChoice[];
}

export interface Question {
  kind: AssistanceKind;
  id: string;
  /** The monitor they ask to see. */
  display?: DisplayChoice;
}

export interface CustomerDeskState {
  /** What the technician is asking for right now, if anything. */
  question: Question | null;
  /** Permissions in use. Each one can be withdrawn at any moment. */
  active: readonly AssistanceKind[];
  /** The answer is being put into effect. */
  deciding: boolean;
  technicianTalks: boolean;
  pointer: { x: number; y: number } | null;
}

type CustomerHappenings = {
  /** For the record of the session. */
  allowed: { kind: AssistanceKind };
  denied: { kind: AssistanceKind };
  ended: { kind: AssistanceKind };
  /** Allowing it failed on this computer. */
  trouble: { kind: AssistanceKind; error: unknown };
  reshare: undefined;
};

export interface CustomerDeskOptions {
  platform: NonNullable<Ready['platform']>;
  version: string;
  features: readonly AssistanceFeature[];
}

/** One thing to do on this computer. They are done in the order they arrived. */
type Action =
  | ({ kind: 'control' } & Pick<Input, 'id' | 'input' | 'clipboard'>)
  | { kind: 'clipboard'; id: string };

/** What was on the clipboard when somebody looked: a text, or why there is none. */
type Look = { text: string; reason?: undefined } | { text?: undefined; reason: ClipboardFailure };

async function look(tools: CustomerTools, id: string): Promise<Look> {
  try {
    return { text: await tools.readClipboard(id) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('No text')) {
      return { reason: 'empty' };
    }
    return { reason: message.includes('too long') ? 'long' : 'unavailable' };
  }
}

/** The system refuses this one action. The next one may well be possible. */
function refusalOf(error: unknown): ActionRefusal | null {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('Lume in front')) {
    return 'lume';
  }
  if (message.includes('Elevated window')) {
    return 'elevated';
  }
  return message.includes('Application not allowed') ? 'application' : null;
}

/** Whoever goes on writing into the window of Lume is told again. The notice does not stay for ever. */
const tellAgainMs = 5_000;
const actionLimit = 64;
/** Far more than anybody asks in a session. */
const questionLimit = 2_000;
/** Messages in ten seconds, without counting the pointer and the keys. */
const messageLimit = 300;
/** An action that took longer than this to arrive was meant for another moment. */
const lateMs = 2_500;
/** What a cut held back arrives at once. When it lasts longer, a clock has changed. */
const lateForMs = 3_000;
/** A program takes its time to copy. This often it is looked at, and for this long. */
const lookEveryMs = 80;
const copyLimitMs = 1_500;

const idle: CustomerDeskState = {
  question: null,
  active: [],
  deciding: false,
  technicianTalks: false,
  pointer: null,
};

/**
 * The customer's side of the permissions, and the one that counts.
 *
 * Nothing happens on this computer without a permission given here, by hand,
 * for that one thing. Permissions end when the customer withdraws them, stops
 * showing, shows something else or loses the connection.
 */
export class CustomerDesk extends Observable<CustomerDeskState, CustomerHappenings> {
  private channel: RTCDataChannel | null = null;
  private unlisten = (): void => undefined;
  private share: CustomerShare | null = null;
  private frame: CaptureFrameState | null = null;
  private readonly grants = new Map<AssistanceKind, string>();
  private questions: Question[] = [];
  /** Names already used by a question. Each one gets a single answer. */
  private readonly asked = new Set<string>();
  /** Questions withdrawn before an answer. Too many in a row, and no more are shown. */
  private readonly withdrawn = new Quota(5, 30_000);
  /** Monitors the customer has agreed to show since they started sharing. */
  private readonly shownDisplays = new Set<number>();
  private actions: Action[] = [];
  private acting = false;
  /** The last refusal told to both people. The same one is not repeated. */
  private refusal: ActionRefusal | null = null;
  private refusalToldAt = 0;
  /** Smallest difference seen between the two clocks. Anything above it is delay. */
  private clockGap = Infinity;
  /** Since when everything arrives late, and the smallest difference since then. */
  private late: { since: number; gap: number } | null = null;
  /** Names the last thing done with the clipboard. Only that one is still of interest. */
  private clipboardUse = 0;

  constructor(private readonly options: CustomerDeskOptions) {
    super(idle);
  }

  attach({ channel }: PeerChannel): void {
    this.detach();
    this.channel = channel;
    const lately = new Quota(messageLimit);
    const introduce = () => this.introduce();
    this.unlisten = follow(channel, {
      open: introduce,
      message: (data) => {
        const message = readAssistance(data);
        if (!message) {
          return;
        }
        if (message.type !== 'input' && message.type !== 'pointer' && !lately.take()) {
          // Nobody works like this. Everything allowed ends here.
          channel.close();
          this.detach();
          return;
        }
        this.receive(message);
      },
      close: () => this.detach(),
    });
    if (channel.readyState === 'open') {
      introduce();
    }
  }

  detach(): void {
    if (!this.channel) {
      return;
    }
    this.unlisten();
    this.unlisten = () => undefined;
    this.withdrawAll();
    this.channel = null;
    this.keepOnlyShownDisplay();
    this.update({ technicianTalks: false, pointer: null });
  }

  /** Started showing something, changed it, or stopped with `null`. */
  setShare(share: CustomerShare | null): void {
    this.withdrawAll();
    this.share = share;
    this.frame = null;
    this.keepOnlyShownDisplay();
    this.introduce();
  }

  setFrame(state: CaptureFrameState): void {
    this.frame = state;
    this.send({ type: 'frame', state });
  }

  /**
   * Say yes to the question with this `id`, the one that was on screen. A
   * different one may have taken its place while the finger was on its way.
   */
  async allow(id: string): Promise<void> {
    const [question] = this.questions;
    const { channel, share } = this;
    if (question?.id !== id || !channel || this.getState().deciding) {
      return;
    }
    this.update({ deciding: true });
    let allow = true;
    try {
      await this.putIntoEffect(question, share);
    } catch (error) {
      allow = false;
      this.emit('trouble', { kind: question.kind, error });
    }
    this.update({ deciding: false });
    if (this.questions[0] !== question || this.channel !== channel || this.share !== share) {
      // Withdrawn, disconnected or no longer sharing while the system answered.
      if (allow) {
        this.undo(question.kind, share);
      }
      return;
    }
    if (allow && question.kind !== 'display') {
      this.grants.set(question.kind, question.id);
      this.clockGap = Infinity;
      this.late = null;
    }
    this.answer(question, allow);
  }

  deny(id: string): void {
    const [question] = this.questions;
    if (question?.id === id && !this.getState().deciding) {
      this.answer(question, false);
    }
  }

  /** Withdraw a permission in use. */
  stop(kind: AssistanceKind): void {
    const id = this.grants.get(kind);
    if (id) {
      this.send({ type: 'stop', kind, id });
      this.finish(kind);
    }
  }

  setTalking(on: boolean): void {
    this.send({ type: 'voice', on });
  }

  private offers(kind: AssistanceKind): boolean {
    const { share } = this;
    if (!share) {
      return false;
    }
    switch (kind) {
      case 'capture':
      case 'record':
        return true;
      case 'control':
        return share.tools !== null;
      case 'clipboard':
        return share.tools !== null && this.options.features.includes('clipboard');
      case 'display':
        return share.tools !== null && (share.displays?.length ?? 0) > 1;
    }
  }

  private introduce(): void {
    const { share, frame } = this;
    this.send({
      type: 'ready',
      control: this.offers('control'),
      features: [...this.options.features],
      platform: this.options.platform,
      version: this.options.version,
    });
    this.send({
      type: 'share',
      active: share !== null,
      source: share?.source ?? 'unknown',
      ...(share?.display === undefined ? {} : { display: share.display }),
      ...(share?.displays ? { displays: share.displays.slice(0, 12) } : {}),
    });
    if (share && frame) {
      this.send({ type: 'frame', state: frame });
    }
  }

  private receive(message: AssistanceMessage): void {
    switch (message.type) {
      case 'hello':
        this.introduce();
        break;
      case 'request':
        this.receiveRequest(message);
        break;
      case 'stop':
        if (this.questions.some(({ id }) => id === message.id)) {
          this.withdrawn.take();
          this.questions = this.questions.filter(({ id }) => id !== message.id);
          this.showQuestion();
        }
        if (this.grants.get(message.kind) === message.id) {
          this.finish(message.kind);
        }
        break;
      case 'input':
        this.receiveInput(message);
        break;
      case 'clipboard-read':
        this.enqueue({ kind: 'clipboard', id: message.id });
        break;
      case 'reshare':
        this.emit('reshare', undefined);
        break;
      case 'pointer':
        this.update({
          pointer: message.x === null || message.y === null ? null : { x: message.x, y: message.y },
        });
        break;
      case 'voice':
        this.update({ technicianTalks: message.on });
        break;
      default:
        break;
    }
  }

  private receiveRequest({
    kind,
    id,
    display,
  }: Extract<AssistanceMessage, { type: 'request' }>): void {
    const refuse = () => this.send({ type: 'decision', kind, id, allow: false });
    // Something this version cannot do is refused before anybody is asked.
    if (
      !this.offers(kind) ||
      this.asked.has(id) ||
      this.asked.size >= questionLimit ||
      this.questions.some((question) => question.kind === kind)
    ) {
      refuse();
      return;
    }
    this.asked.add(id);
    if (kind !== 'display') {
      if (this.grants.has(kind) || !this.withdrawn.open) {
        refuse();
        return;
      }
      this.questions.push({ kind, id });
      this.showQuestion();
      return;
    }
    const choice = this.share?.displays?.find((candidate) => candidate.id === display);
    if (!choice) {
      refuse();
      return;
    }
    const question: Question = { kind, id, display: choice };
    if (this.shownDisplays.has(choice.id)) {
      void this.showAgain(question);
      return;
    }
    if (!this.withdrawn.open) {
      refuse();
      return;
    }
    this.questions.push(question);
    this.showQuestion();
  }

  /** Any other monitor needs a new yes. */
  private keepOnlyShownDisplay(): void {
    this.shownDisplays.clear();
    if (this.share?.display !== undefined) {
      this.shownDisplays.add(this.share.display);
    }
  }

  /** The customer already agreed to show this monitor. Going back to it needs no question. */
  private async showAgain(question: Question): Promise<void> {
    const { share } = this;
    let allow = true;
    try {
      await this.putIntoEffect(question, share);
    } catch (error) {
      allow = false;
      this.emit('trouble', { kind: 'display', error });
    }
    if (this.share === share || allow) {
      this.send({ type: 'decision', kind: 'display', id: question.id, allow });
    }
  }

  private async putIntoEffect(question: Question, share: CustomerShare | null): Promise<void> {
    const tools = share?.tools;
    switch (question.kind) {
      case 'control':
        await tools?.allowControl(question.id);
        break;
      case 'clipboard':
        await tools?.allowClipboard(question.id);
        break;
      case 'display':
        if (share && question.display) {
          await tools?.switchDisplay(question.display.id);
          if (this.share === share) {
            this.shownDisplays.add(question.display.id);
            this.share.display = question.display.id;
            this.introduce();
          }
        }
        break;
      default:
        break;
    }
  }

  private undo(kind: AssistanceKind, share: CustomerShare | null = this.share): void {
    this.actions = this.actions.filter((action) => action.kind !== kind);
    if (kind === 'control') {
      this.refusal = null;
      void share?.tools?.revokeControl().catch(() => undefined);
    } else if (kind === 'clipboard') {
      this.clipboardUse += 1;
      void share?.tools?.revokeClipboard().catch(() => undefined);
    }
  }

  private receiveInput({ id, input, at, clipboard }: Input): void {
    if (this.grants.get('control') !== id || !this.mayAct(input)) {
      return;
    }
    if (at !== undefined && this.isLate(at) && input.kind !== 'up') {
      return;
    }
    const last = this.actions.at(-1);
    if (
      last?.kind === 'control' &&
      last.id === id &&
      last.input.kind === 'move' &&
      input.kind === 'move'
    ) {
      // Only the latest position matters, as long as no click is waiting behind it.
      last.input = input;
      return;
    }
    this.enqueue({ kind: 'control', id, input, clipboard });
  }

  /** Whether an action sent at that moment of the other clock was held back on its way. */
  private isLate(at: number): boolean {
    const now = Date.now();
    const gap = now - at;
    if (gap - this.clockGap <= lateMs) {
      this.clockGap = Math.min(this.clockGap, gap);
      this.late = null;
      return false;
    }
    const late = this.late ?? { since: now, gap };
    this.late = { since: late.since, gap: Math.min(late.gap, gap) };
    if (now - late.since < lateForMs) {
      return true;
    }
    this.clockGap = this.late.gap;
    this.late = null;
    return gap - this.clockGap > lateMs;
  }

  /**
   * While the person is being asked something, only they use this computer. The
   * answer has to be theirs. What was held down can always be let go.
   */
  private mayAct(input: ManualInput): boolean {
    return this.questions.length === 0 || input.kind === 'up';
  }

  private enqueue(action: Action): void {
    if (this.grants.get(action.kind) !== action.id) {
      return;
    }
    if (this.actions.length >= actionLimit) {
      this.stop(action.kind);
      this.emit('trouble', { kind: action.kind, error: new Error('SLOW') });
      return;
    }
    this.actions.push(action);
    void this.actOnQueue();
  }

  private async actOnQueue(): Promise<void> {
    if (this.acting) {
      return;
    }
    this.acting = true;
    try {
      for (let next = this.actions.shift(); next; next = this.actions.shift()) {
        const allowed = next.kind === 'clipboard' || this.mayAct(next.input);
        if (allowed && this.grants.get(next.kind) === next.id) {
          await this.carryOut(next).catch((error: unknown) => this.actionFailed(next, error));
        }
      }
    } finally {
      this.acting = false;
    }
  }

  private async carryOut(action: Action): Promise<void> {
    const tools = this.share?.tools;
    if (!tools) {
      return;
    }
    if (action.kind === 'clipboard') {
      this.clipboardUse += 1;
      this.tellClipboard(action.id, await look(tools, action.id));
      return;
    }
    const { id, input, clipboard } = action;
    const shared = clipboard !== undefined && this.grants.get('clipboard') === clipboard.id;
    if (clipboard?.text) {
      // Without their text on it, pressing would paste something else.
      if (!shared || !(await this.putOnClipboard(tools, clipboard.id, clipboard.text))) {
        return;
      }
    }
    const before = shared && clipboard.text === null ? await look(tools, clipboard.id) : null;
    // The clipboard takes its time. Control may have ended, or a question may have come up.
    if (this.grants.get('control') !== id || !this.mayAct(input)) {
      return;
    }
    await tools.input(id, input);
    this.refusal = null;
    if (before && clipboard) {
      void this.bringCopied(tools, clipboard.id, before);
    }
  }

  private async putOnClipboard(tools: CustomerTools, id: string, text: string): Promise<boolean> {
    this.clipboardUse += 1;
    try {
      await tools.writeClipboard(id, text);
      return true;
    } catch {
      this.tellClipboard(id, { reason: 'unpasted' });
      return false;
    }
  }

  /** Until the program has copied, what is on the clipboard is from before. */
  private async bringCopied(tools: CustomerTools, id: string, before: Look): Promise<void> {
    this.clipboardUse += 1;
    const use = this.clipboardUse;
    for (let waited = 0; waited < copyLimitMs; waited += lookEveryMs) {
      await new Promise((resolve) => setTimeout(resolve, lookEveryMs));
      if (use !== this.clipboardUse) {
        return;
      }
      const now = await look(tools, id);
      if (use !== this.clipboardUse) {
        return;
      }
      const changed = now.text !== before.text || now.reason !== before.reason;
      if (changed && now.reason !== 'unavailable') {
        this.tellClipboard(id, now);
        return;
      }
    }
    // One long text cannot be told from another.
    this.tellClipboard(id, { reason: before.reason === 'long' ? 'long' : 'unchanged' });
  }

  private tellClipboard(id: string, { text, reason }: Look): void {
    if (this.grants.get('clipboard') !== id) {
      return;
    }
    if (reason || !this.send({ type: 'clipboard', id, text: text ?? '' })) {
      this.send({ type: 'clipboard-failed', id, reason: reason ?? 'long' });
    }
  }

  private actionFailed({ kind, id }: Action, error: unknown): void {
    if (this.grants.get(kind) !== id) {
      return;
    }
    if (kind === 'control') {
      const reason = refusalOf(error);
      if (!reason) {
        this.stop('control');
      } else {
        const now = Date.now();
        const again = reason === 'lume' && Math.abs(now - this.refusalToldAt) >= tellAgainMs;
        if (this.refusal === reason && !again) {
          return;
        }
        this.refusal = reason;
        this.refusalToldAt = now;
        this.send({ type: 'refused', reason });
        if (reason === 'lume') {
          // The customer is reading the chat, for example. It is no trouble of theirs.
          return;
        }
      }
    }
    this.emit('trouble', { kind, error });
  }

  private answer(question: Question, allow: boolean): void {
    const { kind, id } = question;
    this.questions = this.questions.filter((other) => other !== question);
    this.send({ type: 'decision', kind, id, allow });
    this.update({ active: [...this.grants.keys()] });
    this.showQuestion();
    this.emit(allow ? 'allowed' : 'denied', { kind });
  }

  private finish(kind: AssistanceKind): void {
    this.grants.delete(kind);
    this.undo(kind);
    this.update({ active: [...this.grants.keys()] });
    this.emit('ended', { kind });
  }

  private withdrawAll(): void {
    for (const { kind, id } of this.questions.splice(0)) {
      this.send({ type: 'decision', kind, id, allow: false });
    }
    this.showQuestion();
    for (const kind of assistanceKind.options) {
      this.stop(kind);
    }
  }

  private showQuestion(): void {
    const question = this.questions[0] ?? null;
    if (question !== this.getState().question) {
      this.update({ question });
    }
  }

  /** Answers whether it could be sent. */
  private send(message: AssistanceMessage): boolean {
    const packed = this.channel?.readyState === 'open' ? pack(message) : null;
    if (packed) {
      this.channel?.send(packed);
    }
    return packed !== null;
  }
}
