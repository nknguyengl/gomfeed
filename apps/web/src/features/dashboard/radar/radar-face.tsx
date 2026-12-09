'use client';

import type { Channel } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { useId } from 'react';

import { type DustSpeck, RADAR_RINGS, type RadarSector, radiusOf } from '@/data/radar-view';
import { useChannelName } from '@/lib/source-display';

/** The face is drawn on a 500-unit square; the rim sits at R, which is RIM_PERCENT of the box. */
const C = 250;
const R = 234;
const MINUTE = 60_000;
const AGE_KEY = { 60: 'hour', 360: 'sixHours', 1440: 'day' } as const;
/** A speck's place is a percent of the box; the face draws in units. */
const UNITS_PER_PERCENT = 5;

/** Rounded to a hundredth: the server's and the browser's sine may differ in the last digits, and the markup must match. */
const round = (n: number): number => Math.round(n * 100) / 100;

const point = (deg: number, r: number): [number, number] => {
  const a = (deg * Math.PI) / 180;
  return [round(C + r * Math.sin(a)), round(C - r * Math.cos(a))];
};

/** A slice from the centre to the rim, clockwise from `from` to `to` degrees. */
function slice({ from, to }: Pick<RadarSector, 'from' | 'to'>): string {
  if (to - from >= 360) return `M${C} ${C - R}A${R} ${R} 0 1 1 ${C - 0.01} ${C - R}Z`;
  const [x1, y1] = point(from, R);
  const [x2, y2] = point(to, R);
  return `M${C} ${C}L${x1} ${y1}A${R} ${R} 0 ${to - from > 180 ? 1 : 0} 1 ${x2} ${y2}Z`;
}

/**
 * The radar's paper: a disc, one slice per channel (the filtered one shaded, the quiet ones greyed),
 * the read posts as dust, the 1, 6 and 24 hour rings, the channel boundaries and the listening
 * channels' names around the rim; the stage names the quiet ones. Age labels ride a boundary, where
 * no blip lands (blips keep inside 12%–88% of a slice): the one the quiet slices start at, else the
 * last, and they run into the wider of the two slices it parts, whose blips keep further off. One
 * channel puts them at the top, the middle of the gap its blips leave.
 */
export function RadarFace({ sectors, active, dust = [] }: { sectors: readonly RadarSector[]; active: Channel | null; dust?: readonly DustSpeck[] }) {
  const t = useTranslations('dashboard.radar.stage');
  const channelName = useChannelName();
  // React's ids carry characters a url(#…) reference would have to escape.
  const paper = `radar-paper-${useId().replace(/[^\w-]/g, '')}`;
  const split = sectors.length > 1;
  const loud = sectors.filter((sector) => !sector.quiet);
  // With nothing listening every slice is quiet and equal, so each keeps its name.
  const named = loud.length ? loud : sectors;
  const after = split ? (sectors.find((sector) => sector.quiet) ?? sectors.at(-1)!) : null;
  const before = after ? sectors.at(sectors.indexOf(after) - 1)! : null;
  const labelAngle = after?.from ?? 0;
  // Clockwise is to the right on the upper half of the face and to the left on the lower.
  const clockwise = !after || !before || after.to - after.from >= before.to - before.from;
  const rightward = clockwise === Math.cos((labelAngle * Math.PI) / 180) >= 0;

  return (
    <svg className="radar-face" viewBox="0 0 500 500" aria-hidden>
      <defs>
        <radialGradient id={paper}>
          <stop offset="0" className="disc-in" />
          <stop offset="0.75" className="disc-mid" />
          <stop offset="1" className="disc-out" />
        </radialGradient>
      </defs>
      <circle cx={C} cy={C} r={R} fill={`url(#${paper})`} />
      {sectors.map((sector) => (
        <path
          key={sector.channel}
          className="sector"
          data-channel={sector.channel}
          data-on={active === sector.channel ? '' : undefined}
          data-quiet={sector.quiet && loud.length ? '' : undefined}
          d={slice(sector)}
        />
      ))}
      {dust.map((speck) => (
        <circle key={speck.key} className="dust" cx={speck.x * UNITS_PER_PERCENT} cy={speck.y * UNITS_PER_PERCENT} r={1.5} />
      ))}
      {RADAR_RINGS.map((minutes) => {
        const r = R * radiusOf(minutes * MINUTE);
        const [x, y] = point(labelAngle, r);
        return (
          <g key={minutes}>
            <circle className={minutes === 1440 ? 'rim' : 'ring'} cx={C} cy={C} r={r} />
            <text className={`age age-${minutes}`} x={rightward ? x + 4 : x - 4} y={y - 10} textAnchor={rightward ? 'start' : 'end'}>
              {t(AGE_KEY[minutes])}
            </text>
          </g>
        );
      })}
      {split
        ? sectors.map((sector) => {
            const [x1, y1] = point(sector.from, R);
            const [x2, y2] = point(sector.from, R + 9);
            return (
              <g key={sector.channel}>
                <line className="axis" x1={C} y1={C} x2={x1} y2={y1} />
                <line className="tick" x1={x1} y1={y1} x2={x2} y2={y2} />
              </g>
            );
          })
        : null}
      {named.map((sector) => {
        const [x, y] = point((sector.from + sector.to) / 2, R + 24);
        const anchor = Math.abs(x - C) < 30 ? 'middle' : x > C ? 'start' : 'end';
        return (
          <text key={sector.channel} className="ch" x={x} y={y + 4} textAnchor={anchor}>
            {channelName(sector.channel)}
          </text>
        );
      })}
    </svg>
  );
}
