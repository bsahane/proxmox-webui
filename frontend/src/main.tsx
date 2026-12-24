import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import './styles/index.css';

// Pages load as separate files whose names change with every release. A tab left open across an update asks for one that
// is gone: reload once to pick up the new release. A running exam is kept in the browser, so nothing is lost.
window.addEventListener('vite:preloadError', (e) => {
  const last = Number(sessionStorage.getItem('reloaded_at'));
  if (Date.now() - last < 60_000) return; // already tried: the server is down, not updated
  sessionStorage.setItem('reloaded_at', String(Date.now()));
  e.preventDefault();
  location.reload();
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

