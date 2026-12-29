import { useMemo, useState } from 'react';

const plain = (value: unknown): unknown => (typeof value === 'string' ? value.trim() : value);

function only<Fields extends object>(
  edits: Partial<Fields>,
  keep: (name: keyof Fields) => boolean,
): Partial<Fields> {
  return Object.fromEntries(
    Object.entries(edits).filter(([name]) => keep(name as keyof Fields)),
  ) as Partial<Fields>;
}

/** The ones that are not what is already saved. Spaces around a text are not a change. */
export const changesIn = <Fields extends object>(
  edits: Partial<Fields>,
  saved: Fields,
): Partial<Fields> => only(edits, (name) => plain(edits[name]) !== plain(saved[name]));

/** What has been written since `sent` was. */
export const editsAfter = <Fields extends object>(
  edits: Partial<Fields>,
  sent: Partial<Fields>,
): Partial<Fields> => only(edits, (name) => !(name in sent) || edits[name] !== sent[name]);

export interface Edits<Fields extends object> {
  /** What the form shows. */
  values: Fields;
  /** What there is to save. */
  changes: Partial<Fields>;
  changed: boolean;
  edit: (changes: Partial<Fields>) => void;
  /** These are saved. What was written meanwhile is not. */
  settle: (sent: Partial<Fields>) => void;
}

/**
 * What somebody is changing, over what the service has. Only what they touch
 * is theirs: the rest follows whatever others save, and never goes back.
 */
export function useEdits<Fields extends object>(saved: Fields): Edits<Fields> {
  const [edits, setEdits] = useState<Partial<Fields>>({});
  const changes = changesIn(edits, saved);
  const write = useMemo(
    () => ({
      edit: (more: Partial<Fields>) => setEdits((current) => ({ ...current, ...more })),
      settle: (sent: Partial<Fields>) => setEdits((current) => editsAfter(current, sent)),
    }),
    [],
  );
  return {
    values: { ...saved, ...edits },
    changes,
    changed: Object.keys(changes).length > 0,
    ...write,
  };
}
