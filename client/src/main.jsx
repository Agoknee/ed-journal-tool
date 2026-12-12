import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import AuthGate from './components/AuthGate.jsx';
import { LiveUpdatesProvider } from './hooks/LiveUpdatesProvider.jsx';
import AfkConsoleWindow from './pages/missions/AfkConsoleWindow.jsx';
import { consoleWindowCommanderId } from './pages/missions/afk-console-window.js';
import './index.css';
import './pages/missions/missions.css';

// A detached AFK Monitor console window shows only that console, not the dashboard.
const consoleCommanderId = consoleWindowCommanderId();

// Live updates start only once the API can be used (see AuthGate).
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AuthGate>
      <LiveUpdatesProvider>
        {consoleCommanderId === null ? <App /> : <AfkConsoleWindow commanderId={consoleCommanderId} />}
      </LiveUpdatesProvider>
    </AuthGate>
  </StrictMode>,
);
