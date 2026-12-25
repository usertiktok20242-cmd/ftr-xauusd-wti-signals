import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);

// Register the service worker so the app can be installed on Android/desktop Chrome.
// Only in production builds, and only over HTTPS (or localhost).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Install prompt simply won't appear if registration fails.
    });
  });
}
