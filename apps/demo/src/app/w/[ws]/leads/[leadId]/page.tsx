import { SAMPLE_LEAD_IDS } from '../../../../../data/sample-leads';
import { DEMO_HOME } from '../../../../../routes';
import { Redirect } from '../../../../../screens/pages';

export const dynamicParams = false;
export const generateStaticParams = () => SAMPLE_LEAD_IDS.map((leadId) => ({ leadId }));

/** A lead's own link opens the leads screen with that lead picked, as in the app. */
export default async function Page({ params }: { params: Promise<{ leadId: string }> }) {
  return <Redirect href={`${DEMO_HOME}/leads?lead=${(await params).leadId}`} />;
}
