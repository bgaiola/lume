import { useId } from 'react';

import { chooseLanguage, language, languages, t, type Language } from './text';

/** Each language by its own name, so that it can be found without knowing the current one. */
export function LanguageChoice(): JSX.Element {
  const id = useId();
  return (
    <span className="language-choice">
      <label htmlFor={id}>{t('Idioma')}</label>
      <select
        id={id}
        className="field"
        value={language()}
        onChange={(event) => chooseLanguage(event.target.value as Language)}
      >
        {Object.entries(languages).map(([code, name]) => (
          <option key={code} value={code} lang={code}>
            {name}
          </option>
        ))}
      </select>
    </span>
  );
}
