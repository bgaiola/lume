import { chatTextLimit, readChat, type ChatMessage } from '@lume/protocol';

import { follow } from './channel';
import { Observable } from './observable';
import { type PeerChannel } from './peer-session';
import { Quota } from './quota';

export interface ChatEntry {
  id: string;
  mine: boolean;
  text: string;
  at: number;
  /** For own messages. `lost`: the person it was written for left without receiving it. */
  status: 'sending' | 'delivered' | 'lost';
  /** Who it was written for. Absent only while nobody has ever arrived. */
  to?: string;
}

export interface ChatState {
  /** `silent`: connected to somebody whose version of Lume does not answer. */
  status: 'waiting' | 'ready' | 'silent';
  entries: readonly ChatEntry[];
  typing: boolean;
}

/** Where the conversation survives reloading the page. */
export interface ChatMemory {
  load(): string | null;
  save(text: string): void;
}

const historyLimit = 300;
/** In ten seconds. Everything written during a long cut fits. */
const messageLimit = 200;
/** An older service does not say who arrived. It equals nobody, not even itself. */
const unknownVisit = '?';
const answerLimitMs = 6_000;
const typingShownMs = 4_000;
const typingEveryMs = 2_500;

/**
 * The conversation. It outlives the connection that carries it: what was
 * written during a cut is delivered afterwards, and nothing appears twice.
 */
export class ChatLog extends Observable<ChatState, { message: ChatEntry }> {
  /** Written and not sent yet. It is here so that closing the panel does not lose it. */
  draft = '';
  private channel: RTCDataChannel | null = null;
  /** The last person here. Null when there has not been one. */
  private visit: string | null;
  private unlisten = (): void => undefined;
  private silence: ReturnType<typeof setTimeout> | undefined;
  private typingEnds: ReturnType<typeof setTimeout> | undefined;
  private saidTypingAt = 0;
  private readonly lately = new Quota(messageLimit);

  constructor(private readonly memory?: ChatMemory) {
    const { visit, entries } = recall(memory);
    super({ status: 'waiting', entries, typing: false });
    this.visit = visit;
  }

  attach({ channel, visit }: PeerChannel): void {
    this.detach();
    // What was meant for one person never goes to another. Without a name to
    // compare, whoever arrives counts as somebody else.
    this.visit = visit ?? unknownVisit;
    this.change((entry) => {
      if (entry.status !== 'sending') {
        return entry;
      }
      if (entry.to === undefined) {
        return { ...entry, to: this.visit ?? unknownVisit };
      }
      return entry.to === visit ? entry : { ...entry, status: 'lost' };
    });
    this.channel = channel;

    const greet = () => {
      this.transmit({ type: 'chat-hello', reply: false });
      clearTimeout(this.silence);
      this.silence = setTimeout(() => this.update({ status: 'silent' }), answerLimitMs);
    };
    this.unlisten = follow(channel, {
      open: greet,
      message: (data) => {
        const message = readChat(data);
        // What does not fit is not confirmed, so whoever wrote it knows.
        if (message && this.lately.take()) {
          this.receive(message);
        }
      },
      close: () => this.detach(),
    });
    if (channel.readyState === 'open') {
      greet();
    }
  }

  detach(): void {
    this.unlisten();
    this.unlisten = () => undefined;
    clearTimeout(this.silence);
    clearTimeout(this.typingEnds);
    this.channel = null;
    if (this.getState().status !== 'waiting' || this.getState().typing) {
      this.update({ status: 'waiting', typing: false });
    }
  }

  /** Delivered now, or as soon as the other person is back. */
  send(text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > chatTextLimit) {
      return false;
    }
    const entry: ChatEntry = {
      id: crypto.randomUUID(),
      mine: true,
      text: trimmed,
      at: Date.now(),
      status: 'sending',
      ...(this.visit ? { to: this.visit } : {}),
    };
    this.append(entry);
    if (this.getState().status === 'ready') {
      this.transmit({ type: 'chat-message', id: entry.id, text: entry.text });
    }
    return true;
  }

  /** Call it on every key. It says so only now and then. */
  typing(): void {
    if (this.getState().status === 'ready' && Date.now() - this.saidTypingAt > typingEveryMs) {
      this.saidTypingAt = Date.now();
      this.transmit({ type: 'chat-typing' });
    }
  }

  private receive(message: ChatMessage): void {
    switch (message.type) {
      case 'chat-hello':
        clearTimeout(this.silence);
        if (!message.reply) {
          this.transmit({ type: 'chat-hello', reply: true });
        }
        if (this.getState().status !== 'ready') {
          this.update({ status: 'ready' });
          for (const { id, text, status, mine } of this.getState().entries) {
            if (mine && status === 'sending') {
              this.transmit({ type: 'chat-message', id, text });
            }
          }
        }
        break;
      case 'chat-message': {
        this.transmit({ type: 'chat-received', id: message.id });
        clearTimeout(this.typingEnds);
        if (this.getState().typing) {
          this.update({ typing: false });
        }
        if (!this.getState().entries.some((entry) => entry.id === message.id)) {
          const entry: ChatEntry = {
            id: message.id,
            mine: false,
            text: message.text,
            at: Date.now(),
            status: 'delivered',
          };
          this.append(entry);
          this.emit('message', entry);
        }
        break;
      }
      case 'chat-received':
        this.change((entry) =>
          entry.mine && entry.id === message.id ? { ...entry, status: 'delivered' } : entry,
        );
        break;
      case 'chat-typing':
        if (!this.getState().typing) {
          this.update({ typing: true });
        }
        clearTimeout(this.typingEnds);
        this.typingEnds = setTimeout(() => this.update({ typing: false }), typingShownMs);
        break;
    }
  }

  private append(entry: ChatEntry): void {
    this.keep([...this.getState().entries.slice(1 - historyLimit), entry]);
  }

  private change(edit: (entry: ChatEntry) => ChatEntry): void {
    this.keep(this.getState().entries.map(edit));
  }

  private keep(entries: readonly ChatEntry[]): void {
    this.update({ entries });
    try {
      this.memory?.save(JSON.stringify({ visit: this.visit, entries }));
    } catch {
      // Storage may be full or forbidden. The conversation goes on in memory.
    }
  }

  private transmit(message: ChatMessage): void {
    if (this.channel?.readyState === 'open') {
      this.channel.send(JSON.stringify(message));
    }
  }
}

function recall(memory: ChatMemory | undefined): {
  visit: string | null;
  entries: readonly ChatEntry[];
} {
  try {
    const saved = JSON.parse(memory?.load() ?? 'null') as {
      visit?: unknown;
      entries?: unknown;
    } | null;
    if (Array.isArray(saved?.entries)) {
      return {
        visit: typeof saved.visit === 'string' ? saved.visit : null,
        entries: saved.entries.filter(isEntry).slice(-historyLimit),
      };
    }
  } catch {
    // Damaged, or not there. Start with nothing.
  }
  return { visit: null, entries: [] };
}

function isEntry(value: unknown): value is ChatEntry {
  const entry = value as Partial<ChatEntry> | null;
  return (
    typeof entry?.id === 'string' &&
    typeof entry.text === 'string' &&
    typeof entry.at === 'number' &&
    typeof entry.mine === 'boolean' &&
    ['sending', 'delivered', 'lost'].includes(entry.status ?? '')
  );
}
