import { sessionOutcomeSchema, type SessionOutcome } from '@lume/protocol';
import { t } from '@lume/ui';
import { useId } from 'react';

import { outcomes } from './words';

export function OutcomeChoice({
  value,
  onChange,
}: {
  value: SessionOutcome | null;
  onChange: (outcome: SessionOutcome) => void;
}): JSX.Element {
  const id = useId();
  return (
    <fieldset className="choice">
      <legend className="mb-2 font-semibold">{t('¿Cómo ha quedado?')}</legend>
      {sessionOutcomeSchema.options.map((option) => (
        <label key={option}>
          <input
            type="radio"
            name={id}
            checked={value === option}
            onChange={() => onChange(option)}
          />
          {outcomes[option]()}
        </label>
      ))}
    </fieldset>
  );
}
