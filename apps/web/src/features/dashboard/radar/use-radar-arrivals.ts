import { useState } from 'react';

import { newArrivals, type RadarLead } from '@/data/radar-view';

interface ArrivalState {
  leads: readonly RadarLead[] | undefined;
  /** Every lead id this screen has shown; null until the first read, which is the baseline. */
  seen: ReadonlySet<string> | null;
  arrivals: readonly RadarLead[];
}

const NONE: readonly RadarLead[] = [];

/**
 * The leads that just came onto the radar between two reads of its list, newest first and at most
 * three, for the arrival motion. The first read only sets the baseline. A lead counts once: it was
 * never shown here and was detected within `ARRIVAL_WINDOW_MS` of `now`, so an old lead read again
 * after a reconnect lands quietly. A lead enters the radar once it has a score, so its arrival is
 * when scoring finishes: seconds after detection, or minutes in a busy run.
 */
export function useRadarArrivals(leads: readonly RadarLead[] | undefined, now: number): readonly RadarLead[] {
  const [state, setState] = useState<ArrivalState>(() => ({ leads, seen: leads ? new Set(leads.map((l) => l.id)) : null, arrivals: NONE }));
  if (leads !== state.leads) {
    // Derived during render from the previous list, as React recommends for state that follows props.
    const arrivals = leads && state.seen ? newArrivals(state.seen, leads, now) : NONE;
    const seen = leads ? new Set([...(state.seen ?? []), ...leads.map((l) => l.id)]) : state.seen;
    setState({ leads, seen, arrivals });
    return arrivals;
  }
  return state.arrivals;
}
