import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { BrandLogoSvg } from '@gomfeed/web-kit/brand-logo';
import { BrandMarkSvg } from '@gomfeed/web-kit/brand-mark';
import { ImageResponse } from 'next/og';

import en from '../../../messages/en.json';
import vi from '../../../messages/vi.json';
import type { SiteLocale } from '../../site-config';
import { HERO_LEADS, NETWORK_NAMES, NETWORKS } from '../landing/landing-data';

/** The size Facebook, X, Zalo and LinkedIn crop share images to. */
export const SHARE_IMAGE_SIZE = { width: 1200, height: 630 };

const MESSAGES = { vi, en } as const;

// The landing page's colours.
const PAPER = '#fdfcfa';
const SURFACE = '#ffffff';
const INK = '#1c1a17';
const MUTED = '#504e4b';
const LINE = 'rgba(28, 26, 23, 0.14)';
const HOT = '#b93c0a';
const HOT_BG = 'rgba(234, 88, 12, 0.1)';

/** Geist, the landing page's face, as static TrueType with the Vietnamese letters: next/og reads no woff2. */
const FONT_DIR = path.join(process.cwd(), 'assets/fonts');
const fonts = () =>
  Promise.all([
    readFile(path.join(FONT_DIR, 'Geist-Medium.ttf')).then((data) => ({ name: 'Geist', data, weight: 500 as const })),
    readFile(path.join(FONT_DIR, 'Geist-SemiBold.ttf')).then((data) => ({ name: 'Geist', data, weight: 600 as const })),
  ]);

const card = { display: 'flex', background: SURFACE, border: `1px solid ${LINE}`, borderRadius: 14 } as const;

/** Curves from `from` points on the left edge to `to` points on the right edge of a w×h box. */
function Wires({ width, height, from, to }: { width: number; height: number; from: number[]; to: number[] }) {
  const pairs = from.length >= to.length ? from.map((y) => [y, to[0]!]) : to.map((y) => [from[0]!, y]);
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      {pairs.map(([a, b]) => (
        <path
          key={`${a}-${b}`}
          d={`M0 ${a} C ${width / 2} ${a}, ${width / 2} ${b}, ${width} ${b}`}
          fill="none"
          stroke={INK}
          strokeOpacity={0.28}
          strokeWidth={2}
        />
      ))}
    </svg>
  );
}

/**
 * The share card for one language: the brand, the front page's headline and what Gomfeed is, and
 * the hero's picture of posts from four networks running into Gomfeed and out as scored leads.
 * The posts and the leads are the landing page's sample data, not real people.
 */
function OgCard({ locale }: { locale: SiteLocale }) {
  const { hero, meta } = MESSAGES[locale].landing;
  const rowH = 76;
  const gap = 12;
  const flowH = NETWORKS.length * rowH + (NETWORKS.length - 1) * gap;
  const srcY = NETWORKS.map((_, i) => i * (rowH + gap) + rowH / 2);
  const leadH = 84;
  const leadGap = 18;
  const leadsTop = (flowH - (HERO_LEADS.length * leadH + (HERO_LEADS.length - 1) * leadGap)) / 2;
  const leadY = HERO_LEADS.map((_, i) => leadsTop + i * (leadH + leadGap) + leadH / 2);

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 60,
        background: PAPER,
        color: INK,
        fontFamily: 'Geist',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <BrandMarkSvg size={46} ink={INK} paper={PAPER} />
        <span style={{ fontSize: 32, fontWeight: 600, letterSpacing: '-0.02em' }}>Gomfeed</span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', flexDirection: 'column', width: 400 }}>
          <span style={{ fontSize: 54, fontWeight: 500, lineHeight: 1.06, letterSpacing: '-0.035em', textWrap: 'balance' }}>
            {hero.title}
          </span>
          <span style={{ marginTop: 26, fontSize: 24, color: MUTED, lineHeight: 1.3, textWrap: 'balance' }}>{meta.ogTagline}</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap, width: 256 }}>
            {NETWORKS.map((n) => (
              <div key={n} style={{ ...card, height: rowH, alignItems: 'center', gap: 12, padding: '0 14px' }}>
                <BrandLogoSvg name={n} size={26} color={INK} />
                <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, gap: 3 }}>
                  <span style={{ fontSize: 16, fontWeight: 600 }}>{NETWORK_NAMES[n]}</span>
                  <span style={{ fontSize: 14, color: MUTED, lineHeight: 1.25 }}>{hero.sources[n]}</span>
                </div>
              </div>
            ))}
          </div>
          <Wires width={46} height={flowH} from={srcY} to={[flowH / 2]} />
          <BrandMarkSvg size={56} ink={INK} paper={PAPER} />
          <Wires width={46} height={flowH} from={[flowH / 2]} to={leadY} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: leadGap, width: 236 }}>
            {HERO_LEADS.map((l) => (
              <div key={l.key} style={{ ...card, height: leadH, flexDirection: 'column', justifyContent: 'center', gap: 6, padding: '0 14px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                  <span
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 26,
                      height: 26,
                      borderRadius: 13,
                      background: INK,
                      color: PAPER,
                      fontSize: 11,
                      fontWeight: 600,
                    }}
                  >
                    {l.initials}
                  </span>
                  <span style={{ flex: 1, fontSize: 15, fontWeight: 600, whiteSpace: 'nowrap' }}>{l.name}</span>
                  <span style={{ padding: '2px 7px', borderRadius: 7, background: HOT_BG, color: HOT, fontSize: 14, fontWeight: 600 }}>
                    {`${l.score}%`}
                  </span>
                </div>
                <span style={{ fontSize: 13, color: MUTED, whiteSpace: 'nowrap' }}>{hero.leads[l.key]}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <span style={{ fontSize: 20, color: MUTED }}>gomfeed.com</span>
    </div>
  );
}

/** The share card as a PNG, drawn once at build: out/og/<locale>.png. */
export async function renderShareImage(locale: SiteLocale): Promise<ImageResponse> {
  return new ImageResponse(<OgCard locale={locale} />, { ...SHARE_IMAGE_SIZE, fonts: await fonts() });
}
