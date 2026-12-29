import { chatTextLimit } from '@lume/protocol';
import { type ChatEntry, type ChatLog } from '@lume/webrtc';
import { SendHorizontal } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

import { formatTime, t } from './text';
import { useObservable } from './use-observable';

const address = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)])/;

/** Addresses can be followed, but never without the person's click. */
function Text({ children, links }: { children: string; links: boolean }) {
  if (!links) {
    return <>{children}</>;
  }
  return (
    <>
      {children.split(address).map((piece, index) =>
        index % 2 === 1 ? (
          <a
            key={index}
            href={piece}
            target="_blank"
            rel="noreferrer noopener"
            className="underline"
          >
            {piece}
          </a>
        ) : (
          piece
        ),
      )}
    </>
  );
}

function note(entry: ChatEntry): string {
  const time = formatTime(entry.at);
  if (!entry.mine || entry.status === 'delivered') {
    return time;
  }
  return entry.status === 'sending'
    ? t('{time} · Enviando', { time })
    : t('{time} · Sin entregar', { time });
}

/** The conversation. It is there before, during and after a cut. */
export function ChatPanel({
  chat,
  peer,
  links = true,
}: {
  chat: ChatLog;
  /** Who is on the other side, by name. */
  peer: string;
  /** False where a page cannot be opened from inside the application. */
  links?: boolean;
}): JSX.Element {
  const { entries, status, typing } = useObservable(chat);
  const [draft, setDraft] = useState(chat.draft);
  const fieldId = useId();
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  useEffect(() => {
    // Follow the conversation, unless this person is reading something above.
    if (list.current && atEnd.current) {
      list.current.scrollTop = list.current.scrollHeight;
    }
  }, [entries, typing]);

  const write = (text: string) => {
    chat.draft = text;
    setDraft(text);
  };
  const send = (event?: FormEvent) => {
    event?.preventDefault();
    if (chat.send(draft)) {
      atEnd.current = true;
      write('');
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  };
  const waiting = entries.some((entry) => entry.mine && entry.status === 'sending');

  return (
    <div className="chat">
      <div
        ref={list}
        className="chat-list"
        role="log"
        aria-label={t('Conversación')}
        tabIndex={0}
        onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
          atEnd.current = scrollHeight - scrollTop - clientHeight < 48;
        }}
      >
        {entries.length === 0 && (
          <p className="chat-empty">
            {t(
              'Aquí podéis escribiros durante la sesión. Los mensajes van cifrados y Lume no los guarda.',
            )}
          </p>
        )}
        <ol>
          {entries.map((entry) => (
            <li key={entry.id} className={entry.mine ? 'chat-entry chat-mine' : 'chat-entry'}>
              <span className="sr-only">{entry.mine ? t('Tú') : peer}: </span>
              <p>
                <Text links={links}>{entry.text}</Text>
              </p>
              <small>{note(entry)}</small>
            </li>
          ))}
        </ol>
      </div>
      <p className="chat-status" role="status">
        {typing
          ? t('{peer} está escribiendo…', { peer })
          : status === 'silent'
            ? t('La versión de Lume de {peer} no tiene chat.', { peer })
            : waiting && status === 'waiting'
              ? t('Se entregará en cuanto vuelva la conexión.')
              : ''}
      </p>
      <form className="chat-form" onSubmit={send}>
        <label htmlFor={fieldId} className="sr-only">
          {t('Mensaje')}
        </label>
        <textarea
          id={fieldId}
          rows={1}
          className="field"
          placeholder={t('Escribe a {peer}', { peer })}
          value={draft}
          maxLength={chatTextLimit}
          disabled={status === 'silent'}
          onChange={(event) => {
            write(event.target.value);
            chat.typing();
          }}
          onKeyDown={onKeyDown}
        />
        <button
          type="submit"
          className="action-secondary"
          aria-label={t('Enviar mensaje')}
          disabled={!draft.trim() || status === 'silent'}
        >
          <SendHorizontal size={18} aria-hidden />
        </button>
      </form>
    </div>
  );
}
