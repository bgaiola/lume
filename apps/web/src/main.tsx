import './styles/globals.css';

import { clearScratch, preferredLanguage, reloadWhenOutdated, Safe, speak, t } from '@lume/ui';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import React from 'react';
import ReactDOM from 'react-dom/client';

import { keepSignedIn } from './lib/account';
import { forgetBetweenPeople, queryClient } from './lib/query';
import { router } from './router';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root element in index.html');
}

// Inside somebody else's page it could be made to look like something it is not.
// The host of the panel says so too, with a header.
if (window.top !== window.self) {
  throw new Error('The panel is never shown inside another page.');
}

reloadWhenOutdated();
forgetBetweenPeople();
keepSignedIn();
void clearScratch();
await speak(preferredLanguage(), {
  pt: () => import('./texts/pt.json'),
  en: () => import('./texts/en.json'),
});
document.title = `Lume · ${t('Panel del técnico')}`;

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <Safe>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </Safe>
  </React.StrictMode>,
);
