import './styles/globals.css';

import { reloadWhenOutdated, Safe } from '@lume/ui';
import React from 'react';
import ReactDOM from 'react-dom/client';

import { App } from './app';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root element in index.html');
}

reloadWhenOutdated();

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <Safe>
      <App />
    </Safe>
  </React.StrictMode>,
);
