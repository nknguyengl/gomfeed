import { APP_ONLY_SEGMENTS } from '../../../../routes';
import { AppOnlyPage } from '../../../../screens/pages';

export const dynamicParams = false;
export const generateStaticParams = () => APP_ONLY_SEGMENTS.map((segment) => ({ rest: segment.split('/') }));

export default function Page() {
  return <AppOnlyPage />;
}
