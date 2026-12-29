import {
  fileAckBytes,
  fileChunkBytes,
  fileSizeLimit,
  fileWindowBytes,
  mayRunPrograms,
  readFileMessage,
  safeFileName,
  type FileFailure,
  type FileMessage,
} from '@lume/protocol';

import { follow } from './channel';
import { Observable } from './observable';
import { type PeerChannel } from './peer-session';
import { Quota } from './quota';

/** Where a file being received is written. */
export interface FileSink {
  write(bytes: Uint8Array): Promise<void>;
  finish(): Promise<void>;
  cancel(): Promise<void>;
}

export interface Transfer {
  /** Ours. The sender's name for the file never reaches the interface. */
  id: string;
  direction: 'out' | 'in';
  name: string;
  size: number;
  /** Bytes the receiver has safely written. */
  moved: number;
  state: 'queued' | 'asking' | 'moving' | 'done' | 'declined' | 'cancelled' | 'failed';
  failure?: FileFailure;
  /** Opening it could start a program. */
  risky: boolean;
}

export interface FilesState {
  available: boolean;
  transfers: readonly Transfer[];
}

export interface FileExchangeOptions {
  /** Called once the file has been accepted, and before anything arrives. */
  openSink(transfer: Transfer): Promise<FileSink>;
  /** Files taken without asking. By default none is. It is not in the list yet. */
  acceptAlone?(transfer: Transfer): boolean;
}

interface Outgoing {
  id: string;
  file: File;
  acknowledged: number;
}
interface Incoming {
  id: string;
  /** What the sender calls it. */
  wireId: string;
  size: number;
  sink: FileSink;
  started: boolean;
  received: number;
  written: number;
  acknowledged: number;
  /** Everything has been sent. */
  ending: boolean;
  /**
   * Everything is written, and it is going to its place. From here on only the
   * disk decides: nobody can leave a file there and have it recorded as cancelled.
   */
  placing: boolean;
  /** Writes happen in order, one after the other. */
  tail: Promise<void>;
}

const readBlockBytes = 16 * fileChunkBytes;
/** Kept low so that a click never waits behind a file. */
const bufferLimitBytes = 512 * 1024;
/** Files in the list. Nobody looks for anything among more. */
const listLimit = 500;

/**
 * Files in both directions over one channel, one at a time each way.
 *
 * The receiver decides before anything arrives, and what is written is
 * confirmed as it goes, so progress is real and memory stays bounded.
 */
export class FileExchange extends Observable<
  FilesState,
  { offered: Transfer; finished: Transfer }
> {
  private channel: RTCDataChannel | null = null;
  /** The last person here. Undefined when there has not been one. */
  private visit: string | null | undefined;
  private unlisten = (): void => undefined;
  private readonly sources = new Map<string, File>();
  /** The sender's name for the file being offered or received. */
  private readonly wireIds = new Map<string, string>();
  private outgoing: Outgoing | null = null;
  private incoming: Incoming | null = null;
  /** Offers taken back before anything arrived. Too many, and no more are listened to. */
  private readonly withdrawn = new Quota(5, 60_000);
  private wake = (): void => undefined;

  constructor(private readonly options: FileExchangeOptions) {
    super({ available: false, transfers: [] });
  }

  attach({ channel, visit }: PeerChannel): void {
    this.detach();
    // What was offered to one person never goes to another on its own. Without
    // a name to compare, whoever arrives counts as somebody else.
    const another = this.visit !== undefined && (visit === null || visit !== this.visit);
    this.visit = visit;
    if (another) {
      this.withdraw();
    }
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = bufferLimitBytes / 2;
    const open = () => {
      this.update({ available: true });
      this.next();
    };
    const drained = () => this.wake();
    channel.addEventListener('bufferedamountlow', drained);
    const unfollow = follow(channel, {
      open,
      message: (data) => {
        if (data instanceof ArrayBuffer) {
          this.receiveBytes(new Uint8Array(data));
          return;
        }
        const message = readFileMessage(data);
        if (message) {
          this.receiveMessage(message);
        }
      },
      close: () => this.detach(),
    });
    this.unlisten = () => {
      unfollow();
      channel.removeEventListener('bufferedamountlow', drained);
    };
    if (channel.readyState === 'open') {
      open();
    }
  }

  /** The connection is gone. Files on their way have to be sent again. */
  detach(): void {
    if (!this.channel) {
      return;
    }
    this.unlisten();
    this.unlisten = () => undefined;
    this.channel = null;
    this.update({ available: false });
    const { outgoing, incoming } = this;
    this.outgoing = null;
    this.wake();
    if (incoming && !incoming.placing) {
      this.incoming = null;
      void incoming.sink.cancel().catch(() => undefined);
    }
    for (const { id, direction, state } of this.getState().transfers) {
      if (direction === 'out' && state === 'asking') {
        // Not answered yet: it is offered again on the next connection.
        this.change(id, { state: 'queued' });
      } else if ((state === 'moving' || state === 'asking') && !this.isPlacing(id)) {
        this.change(id, { state: 'failed', failure: 'lost' });
      }
    }
    if (outgoing && this.find(outgoing.id)?.state === 'failed') {
      this.emitFinished(outgoing.id);
    }
  }

  private withdraw(): void {
    for (const { id, direction, state } of this.getState().transfers) {
      if (direction === 'out' && state === 'queued') {
        this.change(id, { state: 'failed', failure: 'lost' });
        this.emitFinished(id);
      }
    }
  }

  offer(files: Iterable<File>): void {
    for (const file of files) {
      const id = crypto.randomUUID();
      this.sources.set(id, file);
      const tooLarge = file.size > fileSizeLimit;
      this.add({
        id,
        direction: 'out',
        name: safeFileName(file.name),
        size: file.size,
        moved: 0,
        state: tooLarge ? 'failed' : 'queued',
        ...(tooLarge ? { failure: 'size' as const } : {}),
        risky: false,
      });
    }
    this.next();
  }

  /** Send again a file that did not get there. One that is too large never will. */
  retry(id: string): void {
    const transfer = this.find(id);
    if (
      transfer?.direction === 'out' &&
      transfer.failure !== 'size' &&
      this.sources.has(id) &&
      isOver(transfer)
    ) {
      this.change(id, { state: 'queued', moved: 0, failure: undefined });
      this.next();
    }
  }

  async accept(id: string): Promise<void> {
    const transfer = this.find(id);
    const { channel } = this;
    if (!channel || transfer?.direction !== 'in' || transfer.state !== 'asking' || this.incoming) {
      return;
    }
    this.change(id, { state: 'moving' });
    let sink: FileSink;
    try {
      sink = await this.options.openSink(transfer);
    } catch {
      if (this.find(id)?.state === 'moving') {
        this.fail(id, 'storage');
      }
      return;
    }
    if (this.channel !== channel || this.find(id)?.state !== 'moving') {
      await sink.cancel().catch(() => undefined);
      return;
    }
    const wireId = this.wireId(id);
    this.incoming = {
      id,
      wireId,
      size: transfer.size,
      sink,
      started: false,
      received: 0,
      written: 0,
      acknowledged: 0,
      ending: false,
      placing: false,
      tail: Promise.resolve(),
    };
    this.send({ type: 'file-accept', id: wireId });
  }

  decline(id: string): void {
    const transfer = this.find(id);
    if (transfer?.direction === 'in' && transfer.state === 'asking') {
      this.change(id, { state: 'declined' });
      this.send({ type: 'file-reject', id: this.wireId(id) });
    }
  }

  /** Stop a file on its way, in either direction. */
  cancel(id: string): void {
    const transfer = this.find(id);
    if (!transfer || isOver(transfer) || this.isPlacing(id)) {
      return;
    }
    if (transfer.state !== 'queued') {
      this.send({ type: 'file-cancel', id: this.wireId(id) });
    }
    this.close(id, { state: 'cancelled' });
  }

  /** Forget the ones that are over. */
  clear(): void {
    const kept = this.getState().transfers.filter((transfer) => !isOver(transfer));
    const ids = new Set(kept.map(({ id }) => id));
    for (const names of [this.sources, this.wireIds]) {
      for (const id of [...names.keys()]) {
        if (!ids.has(id)) {
          names.delete(id);
        }
      }
    }
    this.update({ transfers: kept });
  }

  private next(): void {
    if (this.outgoing || this.channel?.readyState !== 'open') {
      return;
    }
    const transfer = this.getState().transfers.find(
      ({ direction, state }) => direction === 'out' && state === 'queued',
    );
    const file = transfer && this.sources.get(transfer.id);
    if (!transfer || !file) {
      return;
    }
    this.outgoing = { id: transfer.id, file, acknowledged: 0 };
    this.change(transfer.id, { state: 'asking' });
    this.send({ type: 'file-offer', id: transfer.id, name: transfer.name, size: transfer.size });
  }

  private receiveMessage(message: FileMessage): void {
    const { outgoing, incoming } = this;
    switch (message.type) {
      case 'file-offer':
        this.receiveOffer(message);
        break;
      case 'file-accept':
        if (outgoing?.id === message.id && this.find(message.id)?.state === 'asking') {
          this.change(message.id, { state: 'moving' });
          void this.pump(outgoing);
        }
        break;
      case 'file-start':
        if (incoming?.wireId === message.id) {
          incoming.started = true;
        } else if (incoming) {
          incoming.started = false;
        }
        break;
      case 'file-ack':
        if (outgoing?.id === message.id) {
          outgoing.acknowledged = Math.max(
            outgoing.acknowledged,
            Math.min(message.received, outgoing.file.size),
          );
          this.change(message.id, { moved: outgoing.acknowledged });
          this.wake();
        }
        break;
      case 'file-end':
        if (incoming?.wireId === message.id && !incoming.ending) {
          incoming.ending = true;
          void this.complete(incoming);
        }
        break;
      case 'file-reject':
        if (outgoing?.id === message.id) {
          this.close(message.id, { state: 'declined' });
        }
        break;
      case 'file-done':
        if (outgoing?.id === message.id) {
          this.close(message.id, { state: 'done', moved: outgoing.file.size });
        }
        break;
      case 'file-cancel':
        this.closeFromAfar(message.id, { state: 'cancelled' });
        break;
      case 'file-failed':
        this.closeFromAfar(message.id, { state: 'failed', failure: message.reason });
        break;
    }
  }

  private receiveOffer(message: Extract<FileMessage, { type: 'file-offer' }>): void {
    const busy = this.getState().transfers.some(
      ({ direction, state }) => direction === 'in' && (state === 'asking' || state === 'moving'),
    );
    if (busy || !this.withdrawn.open || !this.makeRoom()) {
      this.send({ type: 'file-reject', id: message.id });
      return;
    }
    // A new name for every offer: an answer given to one can never reach another.
    const id = crypto.randomUUID();
    this.wireIds.set(id, message.id);
    const transfer: Transfer = {
      id,
      direction: 'in',
      name: safeFileName(message.name),
      size: message.size,
      moved: 0,
      state: 'asking',
      risky: mayRunPrograms(message.name),
    };
    const alone = this.options.acceptAlone?.(transfer) ?? false;
    this.add(transfer);
    if (alone) {
      void this.accept(transfer.id);
    } else {
      this.emit('offered', transfer);
    }
  }

  private receiveBytes(bytes: Uint8Array): void {
    const { incoming } = this;
    if (!incoming?.started || incoming.ending) {
      return; // Left over from a file already cancelled, or more than there was.
    }
    incoming.received += bytes.byteLength;
    if (incoming.received > incoming.size) {
      this.fail(incoming.id, 'size');
      return;
    }
    incoming.tail = incoming.tail
      .then(async () => {
        if (this.incoming !== incoming) {
          return;
        }
        await incoming.sink.write(bytes);
        incoming.written += bytes.byteLength;
        if (
          incoming.written - incoming.acknowledged >= fileAckBytes ||
          incoming.written === incoming.size
        ) {
          incoming.acknowledged = incoming.written;
          this.change(incoming.id, { moved: incoming.written });
          this.send({ type: 'file-ack', id: incoming.wireId, received: incoming.written });
        }
      })
      .catch(() => {
        if (this.incoming === incoming) {
          this.fail(incoming.id, 'storage');
        }
      });
  }

  private async complete(incoming: Incoming): Promise<void> {
    await incoming.tail;
    if (this.incoming !== incoming) {
      return;
    }
    if (incoming.written !== incoming.size) {
      this.fail(incoming.id, 'lost');
      return;
    }
    incoming.placing = true;
    try {
      await incoming.sink.finish();
    } catch {
      this.fail(incoming.id, 'storage');
      return;
    }
    this.incoming = null;
    this.send({ type: 'file-done', id: incoming.wireId });
    this.change(incoming.id, { state: 'done', moved: incoming.size });
    this.emitFinished(incoming.id);
  }

  private async pump(outgoing: Outgoing): Promise<void> {
    const { channel } = this;
    const { id, file } = outgoing;
    const going = () => this.outgoing === outgoing && channel?.readyState === 'open';
    this.send({ type: 'file-start', id });
    let sent = 0;
    while (sent < file.size) {
      while (
        going() &&
        channel &&
        (sent - outgoing.acknowledged >= fileWindowBytes ||
          channel.bufferedAmount > bufferLimitBytes)
      ) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
      let block: ArrayBuffer;
      try {
        block = await file.slice(sent, sent + readBlockBytes).arrayBuffer();
      } catch {
        if (going()) {
          this.fail(id, 'read');
        }
        return;
      }
      if (!going() || !channel) {
        return;
      }
      for (let at = 0; at < block.byteLength; at += fileChunkBytes) {
        channel.send(block.slice(at, at + fileChunkBytes));
      }
      sent += block.byteLength;
    }
    if (going()) {
      this.send({ type: 'file-end', id });
    }
  }

  /** Something went wrong here. The other end is told. */
  private fail(id: string, reason: FileFailure): void {
    this.send({ type: 'file-failed', id: this.wireId(id), reason });
    this.close(id, { state: 'failed', failure: reason });
  }

  private closeFromAfar(wireId: string, end: Partial<Transfer>): void {
    const transfer = this.getState().transfers.find(
      (candidate) =>
        this.wireId(candidate.id) === wireId &&
        !isOver(candidate) &&
        candidate.state !== 'queued' &&
        !this.isPlacing(candidate.id),
    );
    if (transfer) {
      if (transfer.direction === 'in' && transfer.moved === 0) {
        this.withdrawn.take();
      }
      this.close(transfer.id, end);
    }
  }

  private close(id: string, end: Partial<Transfer>): void {
    if (this.incoming?.id === id) {
      const { sink, tail } = this.incoming;
      this.incoming = null;
      void tail.then(() => sink.cancel()).catch(() => undefined);
    }
    this.change(id, end);
    if (this.outgoing?.id === id) {
      this.outgoing = null;
      this.wake();
      if (end.state === 'done') {
        this.sources.delete(id);
      }
    }
    this.emitFinished(id);
    this.next();
  }

  private emitFinished(id: string): void {
    const transfer = this.find(id);
    if (transfer) {
      this.emit('finished', transfer);
    }
  }

  private isPlacing(id: string): boolean {
    return this.incoming?.id === id && this.incoming.placing;
  }

  private find(id: string): Transfer | undefined {
    return this.getState().transfers.find((transfer) => transfer.id === id);
  }

  private wireId(id: string): string {
    return this.wireIds.get(id) ?? id;
  }

  /**
   * Whether one more fits in the list. What did not arrive gives its place
   * away. What did stays until this person clears it.
   */
  private makeRoom(): boolean {
    const { transfers } = this.getState();
    if (transfers.length < listLimit) {
      return true;
    }
    const useless = transfers.find(
      (transfer) => transfer.direction === 'in' && isOver(transfer) && transfer.state !== 'done',
    );
    if (useless) {
      this.wireIds.delete(useless.id);
      this.update({ transfers: transfers.filter((transfer) => transfer !== useless) });
    }
    return useless !== undefined;
  }

  private add(transfer: Transfer): void {
    this.update({ transfers: [...this.getState().transfers, transfer] });
  }

  private change(id: string, change: Partial<Transfer>): void {
    this.update({
      transfers: this.getState().transfers.map((transfer) =>
        transfer.id === id ? { ...transfer, ...change } : transfer,
      ),
    });
  }

  private send(message: FileMessage): void {
    if (this.channel?.readyState === 'open') {
      this.channel.send(JSON.stringify(message));
    }
  }
}

const isOver = ({ state }: Transfer): boolean =>
  state === 'done' || state === 'declined' || state === 'cancelled' || state === 'failed';

/**
 * Collects a file in the browser. Every few megabytes the pieces become one
 * blob, which the browser is free to move to disk.
 */
export function browserSink(onFinish: (file: Blob) => void): FileSink {
  let settled: Blob[] = [];
  let recent: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  const settle = () => {
    settled.push(new Blob(recent));
    recent = [];
    bytes = 0;
  };
  return {
    write(piece) {
      recent.push(new Uint8Array(piece));
      bytes += piece.byteLength;
      if (bytes >= 8 * 1024 * 1024) {
        settle();
      }
      return Promise.resolve();
    },
    finish() {
      settle();
      onFinish(new Blob(settled, { type: 'application/octet-stream' }));
      settled = [];
      return Promise.resolve();
    },
    cancel() {
      settled = [];
      recent = [];
      return Promise.resolve();
    },
  };
}
