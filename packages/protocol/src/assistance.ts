import { z } from 'zod';

export const assistanceChannel = 'lume.assistance.v1';
export const assistanceKind = z.enum(['control', 'capture', 'record']);
export type AssistanceKind = z.infer<typeof assistanceKind>;
const captureFrameState = z.enum(['visible', 'paused', 'recovering']);
export type CaptureFrameState = z.infer<typeof captureFrameState>;
const id = z.string().uuid();
const point = z.number().finite().min(0).max(1);
export const manualInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('move'), x: point, y: point }),
  z.object({
    kind: z.literal('click'),
    x: point,
    y: point,
    button: z.enum(['left', 'right', 'middle']),
  }),
  z.object({ kind: z.literal('key'), key: z.string().min(1).max(16) }),
]);
export type ManualInput = z.infer<typeof manualInput>;
export const assistanceMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello') }),
  z.object({ type: z.literal('ready'), control: z.boolean() }),
  z.object({ type: z.literal('frame'), state: captureFrameState }),
  z.object({ type: z.literal('request'), kind: assistanceKind, id }),
  z.object({ type: z.literal('decision'), kind: assistanceKind, id, allow: z.boolean() }),
  z.object({ type: z.literal('stop'), kind: assistanceKind, id }),
  z.object({ type: z.literal('input'), id, input: manualInput }),
]);
export type AssistanceMessage = z.infer<typeof assistanceMessage>;

export function readAssistance(data: unknown): AssistanceMessage | null {
  if (typeof data !== 'string' || data.length > 512) {
    return null;
  }
  try {
    const result = assistanceMessage.safeParse(JSON.parse(data));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export const chatTextLimit = 1000;
const chatMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('chat-hello'), reply: z.boolean() }),
  z.object({
    type: z.literal('chat-message'),
    id,
    text: z.string().trim().min(1).max(chatTextLimit),
  }),
  z.object({ type: z.literal('chat-received'), id }),
]);
export type ChatMessage = z.infer<typeof chatMessage>;

export function readChat(data: unknown): ChatMessage | null {
  // A JSON-escaped UTF-16 code unit can take six characters on the wire.
  if (typeof data !== 'string' || data.length > 6 * chatTextLimit + 128) {
    return null;
  }
  try {
    const result = chatMessage.safeParse(JSON.parse(data));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
