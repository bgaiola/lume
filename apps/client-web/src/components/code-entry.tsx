import { normalizeSessionCode } from '@lume/shared';
import { ArrowRight } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { isDesktop } from '../lib/desktop-share';

/**
 * Lets a customer reach their session by typing the code.
 *
 * Until this existed the only way in was clicking the technician's link, so
 * the most ordinary support flow there is, reading the code out over the
 * phone, had no path at all. It also rescues anyone whose link was mangled by
 * a mail client or a chat app.
 */
export function CodeEntry(): JSX.Element {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const code = normalizeSessionCode(value);
    if (!code) {
      setError('El código son 5 caracteres. Compruébalo con tu técnico.');
      return;
    }
    window.location.href = isDesktop ? `?code=${code}` : `/${code}`;
  };

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-2">
      <label htmlFor="session-code" className="text-sm font-semibold">
        Código de sesión
      </label>
      <div className="flex max-w-md gap-2">
        <input
          id="session-code"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          placeholder="ABC12"
          maxLength={8}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          aria-invalid={error !== null}
          aria-describedby={error ? 'session-code-error' : undefined}
          className="field flex-1 font-mono text-lg uppercase tracking-[.16em]"
        />
        <button type="submit" className="action-primary">
          Entrar
          <ArrowRight className="h-4 w-4" aria-hidden />
        </button>
      </div>
      {error && (
        <p id="session-code-error" role="alert" className="text-xs text-warm">
          {error}
        </p>
      )}
    </form>
  );
}
