import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import AppRootLayout from './(app)/layout';
import NotFound from './(app)/not-found';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('common');
  return { title: t('appName') };
}

/** A path no route matches: with two root layouts it is drawn inside the app's own. */
export default function GlobalNotFound() {
  return (
    <AppRootLayout>
      <NotFound />
    </AppRootLayout>
  );
}
