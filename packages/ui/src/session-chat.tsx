import { chatTextLimit, readChat, type ChatMessage } from '@lume/protocol';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

interface Entry {
  id: string;
  mine: boolean;
  text: string;
  received: boolean;
}

const historyLimit = 150;
function append(entries: Entry[], entry: Entry) {
  return [...entries.slice(1 - historyLimit), entry];
}

function send(channel: RTCDataChannel, message: ChatMessage) {
  if (channel.readyState !== 'open' || channel.bufferedAmount > 64 * 1024) {
    return false;
  }
  try {
    channel.send(JSON.stringify(message));
    return true;
  } catch {
    return false;
  }
}

export function SessionChat({
  channel,
  peer,
}: {
  channel: RTCDataChannel;
  peer: 'cliente' | 'técnico';
}) {
  const panelId = useId();
  const [available, setAvailable] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [unread, setUnread] = useState(0);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const open = useRef(false);
  const log = useRef<HTMLUListElement>(null);

  useEffect(() => {
    setAvailable(false);
    setUnanswered(false);
    setEntries([]);
    setDraft('');
    setError('');
    setUnread(0);
    let timer: ReturnType<typeof setTimeout>;
    const hello = () => {
      if (channel.readyState !== 'open') {
        return;
      }
      send(channel, { type: 'chat-hello', reply: false });
      clearTimeout(timer);
      timer = setTimeout(() => setUnanswered(true), 6000);
    };
    const close = () => setAvailable(false);
    const onMessage = (event: MessageEvent) => {
      const message = readChat(event.data);
      if (!message) {
        return;
      }
      if (message.type === 'chat-hello') {
        clearTimeout(timer);
        setAvailable(true);
        if (!message.reply) {
          send(channel, { type: 'chat-hello', reply: true });
        }
      } else if (message.type === 'chat-message') {
        setEntries((previous) =>
          append(previous, {
            id: message.id,
            text: message.text,
            mine: false,
            received: true,
          }),
        );
        if (!open.current) {
          setUnread((count) => Math.min(count + 1, historyLimit));
        }
        send(channel, { type: 'chat-received', id: message.id });
      } else {
        setEntries((previous) =>
          previous.map((entry) =>
            entry.mine && entry.id === message.id ? { ...entry, received: true } : entry,
          ),
        );
      }
    };
    channel.addEventListener('open', hello);
    channel.addEventListener('close', close);
    channel.addEventListener('message', onMessage);
    hello();
    return () => {
      clearTimeout(timer);
      channel.removeEventListener('open', hello);
      channel.removeEventListener('close', close);
      channel.removeEventListener('message', onMessage);
    };
  }, [channel]);

  useEffect(() => {
    if (expanded && log.current) {
      log.current.scrollTop = log.current.scrollHeight;
    }
  }, [entries, expanded]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !available) {
      return;
    }
    const id = crypto.randomUUID();
    if (!send(channel, { type: 'chat-message', id, text })) {
      setError('No se ha podido enviar. Vuelve a intentarlo.');
      return;
    }
    setEntries((previous) => append(previous, { id, text, mine: true, received: false }));
    setDraft('');
    setError('');
  }

  return (
    <section className="min-w-0 border-b border-line">
      <button
        type="button"
        className="min-h-11 w-full py-3 text-left font-semibold"
        aria-controls={panelId}
        aria-expanded={expanded}
        onClick={() => {
          open.current = !expanded;
          setExpanded(!expanded);
          if (!expanded) {
            setUnread(0);
          }
        }}
      >
        Chat de la sesión{unread > 0 && <span aria-live="polite"> ({unread} sin leer)</span>}
      </button>
      {expanded && (
        <div id={panelId} className="space-y-3 pb-4">
          <ul
            ref={log}
            role="log"
            aria-label="Mensajes de la sesión"
            className="max-h-48 space-y-3 overflow-y-auto"
          >
            {entries.map((entry, index) => (
              <li key={entry.id + index} className="text-sm">
                <span className="font-semibold">
                  {entry.mine ? 'Tú' : peer === 'cliente' ? 'Cliente' : 'Técnico'}
                </span>
                <p className="whitespace-pre-wrap break-words">{entry.text}</p>
                {entry.mine && (
                  <span className="text-xs text-ink-secondary">
                    {entry.received ? 'Entregado' : 'Enviando…'}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <form onSubmit={submit} className="flex flex-wrap gap-2">
            <label htmlFor={panelId + '-text'} className="sr-only">
              Mensaje
            </label>
            <input
              id={panelId + '-text'}
              type="text"
              autoComplete="off"
              maxLength={chatTextLimit}
              className="field min-w-0 flex-1 text-base"
              placeholder="Escribe un mensaje"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button
              type="submit"
              className="action-secondary"
              disabled={!available || !draft.trim()}
            >
              Enviar
            </button>
          </form>
          {!available && (
            <p role="status" className="text-sm text-ink-secondary">
              {unanswered
                ? 'El otro participante no ha respondido al chat. Comprueba que ambos usáis la última versión de Lume.'
                : 'Esperando al chat del otro participante.'}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
