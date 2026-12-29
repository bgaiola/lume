import { t } from '@lume/ui';
import { useId, useState, type FormEvent } from 'react';

import { ApiClientError, rateSession } from '@/lib/api';

const marks = [
  () => t('Muy mal'),
  () => t('Mal'),
  () => t('Regular'),
  () => t('Bien'),
  () => t('Muy bien'),
];

/** Once, at the end. It helps whoever is in charge of the technicians. */
export function Rating({
  code,
  feedbackToken,
  technician,
}: {
  code: string;
  feedbackToken: string;
  technician: string;
}): JSX.Element {
  const [mark, setMark] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [state, setState] = useState<'open' | 'sending' | 'sent' | 'failed'>('open');
  const commentId = useId();

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (mark === null) {
      return;
    }
    setState('sending');
    try {
      await rateSession(code, feedbackToken, {
        rating: mark,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      });
      setState('sent');
    } catch (error) {
      // Already given, perhaps from another window.
      setState(error instanceof ApiClientError && error.statusCode === 409 ? 'sent' : 'failed');
    }
  };

  if (state === 'sent') {
    return (
      <p role="status" className="rating font-medium">
        {t('Gracias. Tu opinión ya está enviada.')}
      </p>
    );
  }
  return (
    <form className="rating" onSubmit={(event) => void send(event)}>
      <fieldset>
        <legend className="font-semibold">
          {t('¿Qué tal te ha atendido {technician}?', { technician })}
        </legend>
        <div className="marks">
          {marks.map((words, index) => (
            <label key={index} data-chosen={mark === index + 1}>
              <input
                type="radio"
                name="rating"
                className="sr-only"
                checked={mark === index + 1}
                onChange={() => setMark(index + 1)}
              />
              <strong>{index + 1}</strong>
              <span>{words()}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {mark !== null && (
        <>
          <label htmlFor={commentId} className="text-sm font-medium">
            {t('¿Quieres añadir algo? (opcional)')}
          </label>
          <textarea
            id={commentId}
            className="field"
            rows={3}
            maxLength={1000}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <button
            type="submit"
            className="action-primary justify-self-start"
            disabled={state === 'sending'}
          >
            {state === 'sending' ? t('Enviando…') : t('Enviar opinión')}
          </button>
        </>
      )}
      {state === 'failed' && (
        <p role="alert" className="text-danger">
          {t('No se ha podido enviar. Vuelve a intentarlo.')}
        </p>
      )}
    </form>
  );
}
