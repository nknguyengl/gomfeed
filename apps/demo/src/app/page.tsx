import { DEMO_HOME } from '../routes';
import { Redirect } from '../screens/pages';

export default function Page() {
  return <Redirect href={DEMO_HOME} />;
}
