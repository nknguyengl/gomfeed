import { type GuideParams, GuidePage, guideMetadata, guideParams } from '../../../../features/docs/guide-page';

export const dynamicParams = false;
export const generateStaticParams = () => guideParams('vi');
export const generateMetadata = ({ params }: { params: GuideParams }) => guideMetadata('vi', params);

export default function Guide({ params }: { params: GuideParams }) {
  return <GuidePage locale="vi" params={params} />;
}
