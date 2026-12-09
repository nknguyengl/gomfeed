import { FaqSection } from './faq-section';
import { FeaturesSection } from './features-section';
import { HeroSection } from './hero-section';
import type { LandingAccess } from './landing-access';
import { LandingFooter } from './landing-footer';
import { LandingNav } from './landing-nav';
import { ProductSection } from './product-section';
import { PromiseSection } from './promise-section';
import { StepsSection } from './steps-section';

import './landing.css';

/**
 * The public front page of this install: what Gom Feed does, how to start, who runs it, and the way
 * in that `access` allows.
 */
export function LandingPage({ access, supportUrl }: { access: LandingAccess; supportUrl: string | null }) {
  return (
    <div className="landing">
      <LandingNav access={access} />
      <main id="top" tabIndex={-1}>
        <HeroSection access={access} />
        <ProductSection />
        <StepsSection />
        <FeaturesSection />
        <PromiseSection />
        <FaqSection supportUrl={supportUrl} />
      </main>
      <LandingFooter access={access} supportUrl={supportUrl} />
    </div>
  );
}
