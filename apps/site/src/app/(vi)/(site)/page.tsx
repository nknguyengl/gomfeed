import type { Viewport } from 'next';
import { setRequestLocale } from 'next-intl/server';

import { LANDING_VIEWPORT, landingMetadata } from '../../../features/landing/landing-meta';
import { LandingPage } from '../../../features/landing/landing-page';

export const generateMetadata = () => landingMetadata('vi');
export const viewport: Viewport = LANDING_VIEWPORT;

export default function HomePage() {
  setRequestLocale('vi');
  return <LandingPage />;
}
