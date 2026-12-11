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

afterEach(() => {
  cleanup();
});
