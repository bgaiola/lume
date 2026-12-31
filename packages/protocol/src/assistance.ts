import { z } from './zod';

/**
 * What the technician and the customer say to each other once connected.
 *
 * Everything here travels peer to peer on one ordered data channel. Installed
 * applications carry their own copy of this file and are updated when their
 * owner decides, so the rules for changing it are strict:
 *
 *  - An older peer ignores a message it cannot parse. Never send it something
 *    it needs to understand: check `features` first.
 *  - An older peer refuses messages above 512 characters. `hello` stays small.
 *  - A field added to an existing message has to be optional.
 */
export const assistanceChannel = 'lume.assistance.v1';

/** Longest text sent to the customer's keyboard in one message. */
export const typedTextLimit = 2_000;
/** Longest text that goes from one clipboard to the other. */
export const clipboardTextLimit = 64_000;
/** Longest message accepted. A letter can take six on the wire. */
const messageLimit = 6 * clipboardTextLimit + 512;

/** Things the technician asks for and the customer allows, one by one. */
export const assistanceKind = z.enum(['control', 'capture', 'record', 'display', 'clipboard']);
export type AssistanceKind = z.infer<typeof assistanceKind>;

/**
 * What one end can do beyond the first version of this protocol.
 *
 *  - `input`: buttons held down, wheel, key combinations and typed text.
 *  - `displays`: the technician may ask to see another monitor.
 *  - `clipboard`: the technician may ask to share the clipboard.
 *  - `files`: understands the files channel.
 *  - `reshare`: can change or pause what is shared without leaving.
 *  - `pointer`: can show where the technician is pointing.
 *  - `voice`: can talk.
 */
export const assistanceFeatures = [
  'input',
  'displays',
  'clipboard',
  'files',
  'reshare',
  'pointer',
  'voice',
] as const;
export type AssistanceFeature = (typeof assistanceFeatures)[number];

/** Names from a newer peer are dropped instead of making the message unreadable. */
const features = z
  .array(z.string().max(32))
  .max(32)
  .transform((names) =>
    names.filter((name): name is AssistanceFeature =>
      (assistanceFeatures as readonly string[]).includes(name),
    ),
  )
  .optional();

/**
 * `paused`: the chosen window is covered. `recovering`: the picture stopped.
 * `secure`: the system is asking the customer something on a protected screen.
 */
const captureFrameState = z.enum(['visible', 'paused', 'recovering', 'secure']);
export type CaptureFrameState = z.infer<typeof captureFrameState>;

/**
 * `unchanged`: pressing left no new text on it. `empty`: what is there is not
 * text. `long`: above the limit. `unpasted`: the text could not be put on it,
 * so nothing was pasted.
 */
const clipboardFailure = z
  .enum(['unchanged', 'empty', 'long', 'unavailable', 'unpasted'])
  .catch('unavailable');
export type ClipboardFailure = z.infer<typeof clipboardFailure>;

/** What the customer is showing. */
export const shareSource = z.enum(['display', 'window', 'browser', 'camera', 'unknown']);
export type ShareSource = z.infer<typeof shareSource>;

export const displayChoice = z.object({
  id: z.number().int().nonnegative(),
  title: z.string().max(80),
});
export type DisplayChoice = z.infer<typeof displayChoice>;

const id = z.string().uuid();
const point = z.number().finite().min(0).max(1);
const mouseButton = z.enum(['left', 'right', 'middle']);
export type MouseButtonName = z.infer<typeof mouseButton>;
export const keyModifier = z.enum(['control', 'shift', 'alt', 'meta']);
export type KeyModifier = z.infer<typeof keyModifier>;
const modifiers = z.array(keyModifier).max(4).optional();

/** Keys with a name. Everything else is typed as text, whatever the keyboard layout. */
export const namedKeys = [
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Delete',
  'Insert',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Meta',
  'ContextMenu',
  'PrintScreen',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
] as const;
export type NamedKey = (typeof namedKeys)[number];

/**
 * One action on the customer's computer.
 *
 * `move`, `click` and `key` are the first version. The rest needs the `input`
 * feature. Each action is complete in itself: a combination carries its
 * modifiers, so a connection that drops cannot leave Ctrl held down. The only
 * exception is `down`, and the customer's side lets go when control ends.
 */
export const manualInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('move'), x: point, y: point }),
  z.object({ kind: z.literal('click'), x: point, y: point, button: mouseButton }),
  z.object({ kind: z.literal('key'), key: z.string().min(1).max(16) }),
  z.object({ kind: z.literal('down'), x: point, y: point, button: mouseButton, modifiers }),
  z.object({ kind: z.literal('up'), x: point, y: point, button: mouseButton }),
  z.object({
    kind: z.literal('wheel'),
    x: point,
    y: point,
    /** Notches of an ordinary wheel. Positive is right and down. */
    dx: z.number().int().min(-20).max(20),
    dy: z.number().int().min(-20).max(20),
    modifiers,
  }),
  z.object({ kind: z.literal('press'), key: z.string().min(1).max(16), modifiers }),
  z.object({ kind: z.literal('text'), text: z.string().min(1).max(typedTextLimit) }),
]);
export type ManualInput = z.infer<typeof manualInput>;
const firstVersionInputs = new Set<ManualInput['kind']>(['move', 'click', 'key']);
/** True when only a peer that announced `input` understands this action. */
export const needsInputFeature = (input: ManualInput): boolean =>
  !firstVersionInputs.has(input.kind);

export const assistanceMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), features }),
  z.object({
    type: z.literal('ready'),
    control: z.boolean(),
    features,
    platform: z
      .enum(['windows', 'macos', 'linux', 'browser', 'mobile'])
      .optional()
      .catch(undefined),
    version: z.string().max(24).optional(),
  }),
  z.object({ type: z.literal('frame'), state: captureFrameState }),
  z.object({
    type: z.literal('share'),
    active: z.boolean(),
    source: shareSource.catch('unknown'),
    display: z.number().int().nonnegative().optional(),
    displays: z.array(displayChoice).max(12).optional(),
  }),
  z.object({
    type: z.literal('request'),
    kind: assistanceKind,
    id,
    /** For `display`: the monitor the technician asks to see. */
    display: z.number().int().nonnegative().optional(),
  }),
  z.object({ type: z.literal('decision'), kind: assistanceKind, id, allow: z.boolean() }),
  z.object({ type: z.literal('stop'), kind: assistanceKind, id }),
  z.object({
    type: z.literal('input'),
    id,
    input: manualInput,
    /**
     * The sender's clock, in milliseconds. A cut holds messages back and
     * delivers them all at once: this lets the customer's side tell a click
     * made now from one made blindly ten seconds ago.
     */
    at: z.number().finite().nonnegative().optional(),
    /**
     * For a combination that copies or pastes, under the permission to share
     * the clipboard. A `text` is put on it before pressing. `null` asks for
     * what pressing leaves on it.
     */
    clipboard: z
      .object({ id, text: z.string().min(1).max(clipboardTextLimit).nullable() })
      .optional(),
  }),
  /**
   * One action was not carried out, and control goes on. `elevated`: the
   * window belongs to a program started as administrator. `application`: the
   * customer has not allowed Lume to use that program. `lume`: the customer
   * has the window of Lume in front, where nothing is written from afar.
   */
  z.object({
    type: z.literal('refused'),
    reason: z.enum(['elevated', 'application', 'lume']).catch('application'),
  }),
  /** Asks the customer to choose what to share again. Nothing changes without them. */
  z.object({ type: z.literal('reshare') }),
  /** Where the technician points, or nothing when they stop. */
  z.object({ type: z.literal('pointer'), x: point.nullable(), y: point.nullable() }),
  /** Asks for what is on the customer's clipboard. */
  z.object({ type: z.literal('clipboard-read'), id }),
  /** What was on it. */
  z.object({ type: z.literal('clipboard'), id, text: z.string().max(clipboardTextLimit) }),
  /** Why it has not been possible. Nobody should believe that an old text is the new one. */
  z.object({ type: z.literal('clipboard-failed'), id, reason: clipboardFailure }),
  z.object({ type: z.literal('voice'), on: z.boolean() }),
]);
export type AssistanceMessage = z.infer<typeof assistanceMessage>;
export type ActionRefusal = Extract<AssistanceMessage, { type: 'refused' }>['reason'];

export function readAssistance(data: unknown): AssistanceMessage | null {
  return read(assistanceMessage, data, messageLimit);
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
  z.object({ type: z.literal('chat-typing') }),
]);
export type ChatMessage = z.infer<typeof chatMessage>;

export function readChat(data: unknown): ChatMessage | null {
  // A JSON-escaped UTF-16 code unit can take six characters on the wire.
  return read(chatMessage, data, 6 * chatTextLimit + 128);
}

function read<T>(schema: z.ZodType<T>, data: unknown, limit: number): T | null {
  if (typeof data !== 'string' || data.length > limit) {
    return null;
  }
  try {
    const result = schema.safeParse(JSON.parse(data));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
