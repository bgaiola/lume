export interface ConnectionStats {
  /** Time a message takes to go and come back. */
  rttMs: number | null;
  fps: number | null;
  width: number | null;
  height: number | null;
  /** Straight to the other computer, or through a relay when a network requires it. */
  route: 'direct' | 'relay' | null;
  kbps: number | null;
}

export const emptyStats: ConnectionStats = {
  rttMs: null,
  fps: null,
  width: null,
  height: null,
  route: null,
  kbps: null,
};

/** The fields read here. TypeScript's own report is an untyped map. */
interface Entry {
  type: string;
  id: string;
  kind?: string;
  timestamp: number;
  selectedCandidatePairId?: string;
  candidateType?: string;
  nominated?: boolean;
  selected?: boolean;
  state?: string;
  localCandidateId?: string;
  remoteCandidateId?: string;
  currentRoundTripTime?: number;
  frameWidth?: number;
  frameHeight?: number;
  framesDecoded?: number;
  bytesReceived?: number;
}

/** Turns the browser's running totals into what is happening now. */
export class StatsReader {
  private last: { frames: number; bytes: number; at: number } | null = null;

  async read(pc: RTCPeerConnection): Promise<ConnectionStats> {
    const report = new Map<string, Entry>();
    (await pc.getStats()).forEach((entry: Entry) => report.set(entry.id, entry));
    return this.summarise(report);
  }

  summarise(report: ReadonlyMap<string, Entry>): ConnectionStats {
    const entries = [...report.values()];
    const chosen = entries.find((entry) => entry.type === 'transport')?.selectedCandidatePairId;
    const pair =
      (chosen ? report.get(chosen) : undefined) ??
      entries.find(
        (entry) =>
          entry.type === 'candidate-pair' &&
          entry.state === 'succeeded' &&
          (entry.selected === true || entry.nominated === true),
      );
    const ends = [pair?.localCandidateId, pair?.remoteCandidateId].map(
      (id) => (id ? report.get(id)?.candidateType : undefined),
    );
    const video = entries.find((entry) => entry.type === 'inbound-rtp' && entry.kind === 'video');

    let fps: number | null = null;
    let kbps: number | null = null;
    if (video) {
      const now = {
        frames: video.framesDecoded ?? 0,
        bytes: video.bytesReceived ?? 0,
        at: video.timestamp,
      };
      const seconds = this.last ? (now.at - this.last.at) / 1000 : 0;
      if (this.last && seconds > 0) {
        fps = Math.max(0, Math.round((now.frames - this.last.frames) / seconds));
        kbps = Math.max(0, Math.round(((now.bytes - this.last.bytes) * 8) / 1000 / seconds));
      }
      this.last = now;
    }
    return {
      rttMs:
        pair?.currentRoundTripTime === undefined
          ? null
          : Math.round(pair.currentRoundTripTime * 1000),
      fps,
      kbps,
      width: video?.frameWidth ?? null,
      height: video?.frameHeight ?? null,
      route: ends.includes('relay') ? 'relay' : ends.some(Boolean) ? 'direct' : null,
    };
  }
}
