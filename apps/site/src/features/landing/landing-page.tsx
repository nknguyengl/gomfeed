import { useLocale, useTranslations } from 'next-intl';

import { JsonLd, softwareApplication } from '../../structured-data';
import { FaqSection } from './faq-section';
import { FeaturesSection } from './features-section';
import { HeroSection } from './hero-section';
import { LandingFooter } from './landing-footer';
import { LandingNav } from './landing-nav';
import { ProductSection } from './product-section';
import { PromiseSection } from './promise-section';
import { StepsSection } from './steps-section';

import './landing.css';

/** The front page of gomfeed.com: what Gomfeed does, how it works, and where to download it. */
export function LandingPage() {
  const t = useTranslations('landing.meta');
  const locale = useLocale();
  return (
    <div className="landing">
      <JsonLd graph={[softwareApplication(locale, t('description'))]} />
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
