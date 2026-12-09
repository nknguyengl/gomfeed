import { WebLink } from './web-link';

/** A source's parameters as `key: value` lines of text; a value that is a web URL is a link. */
export function SourceParamsText({ params }: { params: Readonly<Record<string, string>> }) {
  const entries = Object.entries(params);
  if (entries.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex min-w-0 flex-col gap-0.5 text-xs">
      {entries.map(([key, value]) => (
        <span key={key} className="min-w-0">
          <span className="text-muted-foreground font-mono">{key}: </span>
          <WebLink url={value} />
        </span>
      ))}
    </span>
  );
}
