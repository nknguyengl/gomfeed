import { type GuideParams, GuidePage, guideMetadata, guideParams } from '../../../../features/docs/guide-page';

export const dynamicParams = false;
export const generateStaticParams = () => guideParams('en');
export const generateMetadata = ({ params }: { params: GuideParams }) => guideMetadata('en', params);

export default function Guide({ params }: { params: GuideParams }) {
  return <GuidePage locale="en" params={params} />;
}
