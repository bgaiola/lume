import { normalizeSessionCode } from '@lume/shared';
import { t } from '@lume/ui';
import { ArrowRight } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';

import { sessionPath } from '@/lib/env';
import { interruptedSession } from '@/session/memory';

/** For whoever has been told the code over the phone, or has lost the link. */
export function CodeEntry(): JSX.Element {
  const [value, setValue] = useState('');
  const [wrong, setWrong] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [open] = useState(interruptedSession);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const code = normalizeSessionCode(value);
    if (code) {
      window.location.href = sessionPath(code);
    } else {
      setWrong(true);
      field.current?.focus();
    }
  };

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-2" noValidate>
      {open && (
        <p className="interrupted">
          {t('Tienes una sesión abierta.')}
          <a className="action-primary" href={sessionPath(open)}>
            {t('Volver a la sesión {code}', { code: open })}
          </a>
        </p>
      )}
      <label htmlFor="session-code" className="text-sm font-semibold">
        {t('Código de sesión')}
      </label>
      <div className="flex max-w-md gap-2">
        <input
          ref={field}
          id="session-code"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setWrong(false);
          }}
          placeholder="ABC23"
          maxLength={12}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          aria-invalid={wrong}
          aria-describedby={wrong ? 'session-code-error' : undefined}
          className="field flex-1 font-mono text-lg uppercase tracking-[.16em]"
        />
        <button type="submit" className={open ? 'action-secondary' : 'action-primary'}>
          {t('Entrar')}
          <ArrowRight size={17} aria-hidden />
        </button>
      </div>
      {wrong && (
        <p id="session-code-error" role="alert" className="text-sm font-medium text-danger">
          {t('El código son 5 letras y números. Compruébalo con tu técnico.')}
        </p>
      )}
    </form>
  );
}
