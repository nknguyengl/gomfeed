import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// next/font only works inside the Next build; a face in tests is just its class and variable.
vi.mock('next/font/google', () => ({ Chakra_Petch: () => ({ className: 'font-test', variable: 'font-test', style: {} }) }));

// jsdom lacks the layout and pointer APIs that Base UI popups (Select, Menu, Dialog) call.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}
if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (typeof Element.prototype.scrollIntoView !== 'function') Element.prototype.scrollIntoView = () => {};
// jsdom stubs scrollTo with a console error; the data grid calls it when its rows change.
window.scrollTo = () => {};
Element.prototype.scrollTo = () => {};
// Base UI's scroll area waits for the viewport's running animations before it measures.
if (typeof Element.prototype.getAnimations !== 'function') Element.prototype.getAnimations = () => [];
if (typeof Element.prototype.hasPointerCapture !== 'function') {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
}
if (typeof globalThis.PointerEvent !== 'function') {
  // user-event dispatches PointerEvent; MouseEvent carries every field Base UI reads.
  globalThis.PointerEvent = class extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  } as unknown as typeof PointerEvent;
}

afterEach(() => {
  cleanup();
});
