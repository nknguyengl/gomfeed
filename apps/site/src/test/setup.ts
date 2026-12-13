import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// next/font only works inside the Next build; a face in tests is just its class and variable.
vi.mock('next/font/google', () => ({ Chakra_Petch: () => ({ className: 'font-test', variable: 'font-test', style: {} }) }));

// jsdom has no layout: the footer measures itself with a ResizeObserver.
if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// Reduced motion everywhere: the panels stand still, so no loop needs an observer jsdom lacks.
// Tests of the Worker script run in Node, which has no window.
if (typeof window !== 'undefined') window.matchMedia = (query: string): MediaQueryList => ({
  matches: query.includes('prefers-reduced-motion'),
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
});

afterEach(() => {
  cleanup();
});
