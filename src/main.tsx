import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Recover once if a freshly deployed version replaced hashed JS/CSS chunks
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  try {
    const key = 'manasa_preload_reload_once';
    if (!sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, '1');
      window.location.reload();
    }
  } catch {
    window.location.reload();
  }
});

// Proactively ask any registered service worker to check for a newer deploy
try {
  if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      try {
        void navigator.serviceWorker
          .getRegistration()
          .then((reg) => reg?.update())
          .catch(() => {});
      } catch {
        // Ignore restricted WebView environments
      }
    });
  }
} catch {
  // Ignore restricted WebView environments
}

try {
  createRoot(document.getElementById('root')!).render(<App />);
} catch (err) {
  const showFallback = (window as unknown as {__manasaShowFallback?: (e?: unknown) => void}).__manasaShowFallback;
  if (typeof showFallback === 'function') {
    showFallback(err);
  }
}
