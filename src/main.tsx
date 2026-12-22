import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Recover once if a freshly deployed version replaced hashed JS/CSS chunks
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  const key = 'manasa_preload_reload_once';
  if (!sessionStorage.getItem(key)) {
    sessionStorage.setItem(key, '1');
    window.location.reload();
  }
});

// Proactively ask any registered service worker to check for a newer deploy
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.update())
      .catch(() => {});
  });
}

createRoot(document.getElementById('root')!).render(<App />);
