import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import { reportClientDiagnostic } from './api/client';
import './index.css';

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    const msg = event.message || 'Unhandled browser error';
    if (/WebSocket|ResizeObserver loop/i.test(msg)) return;
    reportClientDiagnostic({
      level: 'error',
      source: 'client',
      category: 'client',
      message: msg,
      details: {
        filename: event.filename || null,
        lineno: event.lineno || null,
        colno: event.colno || null,
      },
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason instanceof Error ? event.reason.message : String(event.reason ?? 'Unhandled promise rejection');
    if (/WebSocket|AbortError/i.test(reason)) return;
    reportClientDiagnostic({
      level: 'error',
      source: 'client',
      category: 'client',
      message: `Unhandled rejection: ${reason}`,
      details: event.reason instanceof Error ? { stack: event.reason.stack?.slice(0, 800) } : null,
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
