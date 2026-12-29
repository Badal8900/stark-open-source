// Must stay the first import: fills in crypto.randomUUID before any module uses it.
import './lib/polyfills';
import './lib/oldNames'; // before anything reads saved settings
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { ErrorBoundary } from './components/ErrorBoundary';
import App from './App';
import { StarkPage } from './pages/StarkPage';
import { initApiBase } from './lib/api';
import { onPhone } from './lib/phone';
import { initAnalytics } from './lib/analytics';
import { installConsoleCapture } from './lib/errorReport';
import './index.css';

installConsoleCapture();

// Opened from the tray icon: the app hands this window the owner's key (see owner_lock.py).
const ownerKey = /^#owner=([0-9a-f]{64})$/.exec(location.hash)?.[1];
if (ownerKey) {
  localStorage.setItem('stark.owner', ownerKey);
  history.replaceState(null, '', location.pathname + location.search);
}

function applyTheme() {
  try {
    const raw = localStorage.getItem('stark-settings');
    const settings = raw ? JSON.parse(raw) : {};
    const theme = settings.theme || 'system';
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
      document.documentElement.classList.remove('light');
    } else if (theme === 'light') {
      document.documentElement.classList.add('light');
      document.documentElement.classList.remove('dark');
    }
  } catch { /* use system default */ }
}

applyTheme();

// Fetch the API base URL from the Tauri backend before rendering.
// This ensures STARK_PORT is defined in one place (the Rust backend).
// In non-Tauri environments this is a no-op.
initApiBase().finally(() => {
  // Kick off analytics init in the background — it's never awaited so
  // a slow/failed identity fetch never delays UI render.
  void initAnalytics();

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <BrowserRouter>
          {/* The Android app is the Stark HUD only: no desktop setup, dashboard or updater. */}
          {onPhone() ? <StarkPage /> : <App />}
        </BrowserRouter>
      </ErrorBoundary>
    </StrictMode>,
  );
});
