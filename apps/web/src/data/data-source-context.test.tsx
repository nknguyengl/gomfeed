import { render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { HubFetcherProvider, useNow } from './data-source-context';

const SERVER_NOW = Date.UTC(2026, 0, 1);

function Clock() {
  return <span>{useNow()}</span>;
}

describe('useNow', () => {
  it('renders the request clock on the server, so the first browser render matches it', () => {
    const html = renderToString(
      <HubFetcherProvider now={SERVER_NOW}>
        <Clock />
      </HubFetcherProvider>,
    );
    expect(html).toContain(String(SERVER_NOW));
  });

  it('moves to the live clock once mounted', () => {
    render(
      <HubFetcherProvider now={SERVER_NOW}>
        <Clock />
      </HubFetcherProvider>,
    );
    expect(Number(screen.getByText(/\d+/).textContent)).toBeGreaterThan(SERVER_NOW);
  });

  it('stays on the given clock when ticking is off', () => {
    render(
      <HubFetcherProvider now={SERVER_NOW} tick={false}>
        <Clock />
      </HubFetcherProvider>,
    );
    expect(screen.getByText(String(SERVER_NOW))).toBeTruthy();
  });
});
