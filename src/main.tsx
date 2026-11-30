import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

// No <StrictMode>: its dev-only double effects would double-start voice and timers.
const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(<App />);
