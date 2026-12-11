import { useTranslations } from 'next-intl';

import { BrandMark } from '@gomfeed/web-kit/brand-mark';

import { HERO_LEADS, NETWORK_NAMES, NETWORKS } from './landing-data';
import { NetworkLogo } from './landing-icons';

const IN_PATHS = [37.5, 112.5, 187.5, 262.5].map((y) => `M0 ${y} C 520 ${y}, 480 150, 1000 150`);
const OUT_PATHS = [50, 150, 250].map((y) => `M0 150 C 520 150, 480 ${y}, 1000 ${y}`);

function Wire({ side, paths }: { side: 'in' | 'out'; paths: string[] }) {
  return (
    <svg className={`lp-flow__wire lp-flow__wire--${side}`} viewBox="0 0 1000 300" preserveAspectRatio="none" aria-hidden="true">
      <g className="lp-flow__base">
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
      <g className="lp-flow__pulse">
        {paths.map((d) => (
          <path key={d} pathLength={100} d={d} />
        ))}
      </g>
    </svg>
  );
}

/** Posts from four networks run into Gom Feed and come out as three scored leads. */
export function HeroFlow() {
  const t = useTranslations('landing.hero');
  return (
    <div className="lp-flow" aria-hidden="true">
      <div className="lp-flow__col lp-flow__col--in">
        {NETWORKS.map((n) => (
          <div key={n} className="lp-flow__src">
            <NetworkLogo name={n} />
            <b>{NETWORK_NAMES[n]}</b>
            <span>{t(`sources.${n}`)}</span>
          </div>
        ))}
      </div>
      <Wire side="in" paths={IN_PATHS} />
      <div className="lp-flow__hub">
        <span className="lp-flow__ring" />
        <span className="lp-flow__ring" />
        <BrandMark />
        <b>Gom Feed</b>
      </div>
      <Wire side="out" paths={OUT_PATHS} />
      <div className="lp-flow__col lp-flow__col--out">
        {HERO_LEADS.map((l) => (
          <div key={l.key} className="lp-flow__got">
            <i>{l.initials}</i>
            <b>{l.name}</b>
            <em>{l.score}%</em>
            <span>{t(`leads.${l.key}`)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
