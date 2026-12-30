import './styles/globals.css';

import {
  askedLanguage,
  chosenLanguage,
  clearScratch,
  preferredLanguage,
  reloadWhenOutdated,
  Safe,
  speak,
} from '@lume/ui';
import React from 'react';
import ReactDOM from 'react-dom/client';

import { App } from './app';
import { legalSlug } from './legal/links';
import { hearLinks, isDesktop } from './lib/desktop-share';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root element in index.html');
}

if (isDesktop) {
  hearLinks();
}
reloadWhenOutdated();
void clearScratch();

// A public page has an address for each language, and the one in Spanish is the
// plain one: whoever comes to index it has a browser in English. A session
// speaks the language of whoever opens it.
const { pathname } = window.location;
const isPublic = !isDesktop && (pathname === '/' || legalSlug(pathname) !== null);
await speak(isPublic ? (askedLanguage() ?? chosenLanguage() ?? 'es') : preferredLanguage(), {
  pt: () => import('./texts/pt.json'),
  en: () => import('./texts/en.json'),
});

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <Safe>
      <App />
    </Safe>
  </React.StrictMode>,
);
