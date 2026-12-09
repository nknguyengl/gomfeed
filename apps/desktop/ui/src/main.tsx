import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { bridge } from './lib/bridge';
import { Wizard } from './wizard';
import './app.css';

// The window follows the system's light or dark appearance.
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => document.documentElement.classList.toggle('dark', dark.matches);
applyTheme();
dark.addEventListener('change', applyTheme);

// No browser context menu (Reload, Inspect) in the shipped app.
if (import.meta.env.PROD) window.addEventListener('contextmenu', (e) => e.preventDefault());

const root = document.getElementById('root');
if (root) createRoot(root).render(<StrictMode><Wizard bridge={bridge} /></StrictMode>);
