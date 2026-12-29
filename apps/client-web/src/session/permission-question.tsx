import { t, useObservable } from '@lume/ui';
import { type CustomerDesk } from '@lume/webrtc';
import { useEffect, useRef, useState } from 'react';

import { permissions } from './words';

/** Long enough to read that the question has changed. */
const thinkMs = 700;

/**
 * The question on screen. When another one takes its place, "Permitir" waits
 * a moment, so that a click meant for the first never lands on the second.
 */
export function PermissionQuestion({
  desk,
  technician,
}: {
  desk: CustomerDesk;
  technician: string;
}): JSX.Element {
  const { question, deciding } = useObservable(desk);
  const [ready, setReady] = useState<string | null>(null);
  const box = useRef<HTMLElement>(null);
  const id = question?.id;
  useEffect(() => {
    if (!id) {
      return;
    }
    // In a small window they may be further down, reading the chat.
    box.current?.scrollIntoView({ block: 'nearest' });
    const timer = setTimeout(() => setReady(id), thinkMs);
    return () => clearTimeout(timer);
  }, [id]);
  useEffect(() => {
    if (!id) {
      return;
    }
    // This page may be behind another window.
    const title = document.title;
    document.title = `(!) ${t('El técnico te pide permiso')}`;
    return () => {
      document.title = title;
    };
  }, [id]);

  return (
    <div role="alert">
      {question && (
        <section ref={box} className="question" aria-labelledby="question-text">
          <p id="question-text" className="text-lg font-semibold">
            {permissions[question.kind].question(technician, question)}
          </p>
          <p>{permissions[question.kind].detail()}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="action-secondary"
              disabled={deciding}
              onClick={() => desk.deny(question.id)}
            >
              {t('No permitir')}
            </button>
            <button
              type="button"
              className="action-primary"
              disabled={deciding || ready !== question.id}
              onClick={() => void desk.allow(question.id)}
            >
              {deciding ? t('Un momento…') : t('Permitir')}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
