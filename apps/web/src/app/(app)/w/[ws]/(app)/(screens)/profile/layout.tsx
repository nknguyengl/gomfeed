import { SettingsShell } from '@/features/settings/settings-shell';

export default function SettingsLayout({ children }: LayoutProps<'/w/[ws]/profile'>) {
  return <SettingsShell>{children}</SettingsShell>;
}
