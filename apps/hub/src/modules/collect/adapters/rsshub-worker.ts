// Child process that runs RSSHub for the hub (forked by the supervisor, IPC only). RSSHub writes
// into process.env, patches globals and can hang or crash on a broken route; out here none of that
// reaches the hub, and the supervisor replaces a dead worker on the next read.
import { createRsshubClient, prepareRsshubEnv, RsshubFetchError } from './rsshub-client.ts';
import { WorkerRequest, type WorkerReply } from './rsshub-worker-protocol.ts';

prepareRsshubEnv();
const client = createRsshubClient();

const reply = (message: WorkerReply): void => {
  process.send?.(message);
};

process.on('message', (raw: unknown) => {
  const request = WorkerRequest.safeParse(raw);
  if (!request.success) return;
  const { id, path, limit } = request.data;
  client.fetch(path, limit).then(
    (feed) => reply({ id, ok: true, ...feed }),
    (err: unknown) =>
      reply({
        id,
        ok: false,
        code: err instanceof RsshubFetchError ? err.code : 'UPSTREAM_BROKEN',
        message: err instanceof Error ? err.message : String(err),
      }),
  );
});

// The hub went away (IPC closed): nothing will read our answers any more.
process.on('disconnect', () => process.exit(0));
