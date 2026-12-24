import { FileArchiveIcon, FolderOpenIcon } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { Lang, SavedDiagnostics } from '../lib/bridge';
import { toastError, useAppVersion } from '../lib/error-report';
import { fill, useStrings } from '../lib/i18n';

/** Saves this window's diagnostic bundle and shows it; the app asks where, the window names no path. */
export interface DiagnosticActions {
  /** Null when the dialog was closed without choosing. */
  save: () => Promise<SavedDiagnostics | null>;
  reveal: () => Promise<void>;
}

/** The button that saves the bundle, what the bundle holds, and what came of the last save. */
export function DiagnosticBundle(props: DiagnosticActions & { lang: Lang }) {
  const s = useStrings();
  const b = s.server.status.logsBundle;
  const version = useAppVersion();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SavedDiagnostics | null>(null);

  const save = async () => {
    setSaving(true);
    try {
      const made = await props.save();
      // Closing the dialog changes nothing: the bundle saved before is still there.
      if (made) setSaved(made);
    } catch (err) {
      setSaved(null);
      toastError(s, err, version);
    } finally {
      setSaving(false);
    }
  };

  const missing = saved?.missing.map((part) => b.parts[part]) ?? [];
  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={saving} onClick={() => void save()}>
          {saving ? <Spinner data-icon="inline-start" aria-hidden /> : <FileArchiveIcon data-icon="inline-start" aria-hidden />}
          {saving ? b.saving : b.save}
        </Button>
        <span role="status" className="text-sm text-muted-foreground">
          {saved && !saving && b.saved}
        </span>
        {saved && !saving && (
          <Button variant="ghost" size="sm" onClick={() => void props.reveal().catch((err: unknown) => toastError(s, err, version))}>
            <FolderOpenIcon data-icon="inline-start" aria-hidden />
            {b.openFolder}
          </Button>
        )}
      </div>
      {!saving && missing.length > 0 && (
        <p className="text-sm text-warn">{fill(b.missing, { parts: new Intl.ListFormat(props.lang).format(missing) })}</p>
      )}
      <p className="text-xs text-muted-foreground">{b.note}</p>
    </div>
  );
}
