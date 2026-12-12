import { renderShareImage } from '../../../features/share/og-card';

/** Drawn once at build into out/og/vi.png; no server answers it. */
export const dynamic = 'force-static';

export const GET = () => renderShareImage('vi');
