import { FaqSection } from './faq-section';
import { FeaturesSection } from './features-section';
import { HeroSection } from './hero-section';
import { LandingFooter } from './landing-footer';
import { LandingNav } from './landing-nav';
import { ProductSection } from './product-section';
import { PromiseSection } from './promise-section';
import { StepsSection } from './steps-section';

import './landing.css';

/** The front page of gomfeed.com: what Gom Feed does, how it works, and where to download it. */
export function LandingPage() {
  return (
    <div className="landing">
      <LandingNav />
      <main id="top" tabIndex={-1}>
        <HeroSection />
        <ProductSection />
        <StepsSection />
        <FeaturesSection />
        <PromiseSection />
        <FaqSection />
      </main>
      <LandingFooter />
    </div>
  );
}
