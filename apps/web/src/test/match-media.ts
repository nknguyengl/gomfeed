// Answers `(width < …rem)` and `(width >= …rem)` queries for a fixed viewport width, so a test
// can put the shell on either side of a breakpoint. Other queries do not match.
export function stubViewportWidth(width: number) {
  window.matchMedia = (query: string): MediaQueryList => {
    const found = /\(width\s*(<|>=)\s*([\d.]+)rem\)/.exec(query);
    const limit = found ? Number(found[2]) * 16 : Number.NaN;
    const matches = found ? (found[1] === '<' ? width < limit : width >= limit) : false;
    return {
      matches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    };
  };
}
