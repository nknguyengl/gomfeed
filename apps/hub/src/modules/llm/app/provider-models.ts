import { eq } from 'drizzle-orm';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { LlmError, type LlmClient } from '../../../platform/llm/llm-client.ts';
import { createProviderClient } from '../../../platform/llm/providers/index.ts';
import type { UrlGuard } from '../../../platform/llm/ssrf-guard.ts';
import type { Actor, Secrets } from '../../../platform/secrets.ts';
import { llmProviders } from '../schema.ts';
import type { RoutedModel } from './model-call.ts';

export type ProviderRow = typeof llmProviders.$inferSelect;

/** Name of the secret holding a provider's key (secret names allow `[a-z0-9_.-]`). */
export const providerSecretName = (providerId: string): string => `llm.${providerId}`;

/** How provider clients reach the network: the URL guard, and a replacement fetch in tests. */
export interface ProviderNetwork {
  guard: UrlGuard;
  fetch?: typeof fetch;
}

/** A client whose every call fails with `error`: a provider that cannot be built is a failed call, recorded like one. */
const failingClient = (model: string, error: LlmError): LlmClient => ({ model, complete: () => Promise.reject(error) });

/**
 * The model of a stored provider, with its key decrypted now (an audited `secret.read`) inside the
 * caller's tenant transaction. The key lives only in the returned client: keep it for one batch.
 */
export async function providerModel(
  tx: Tx,
  secrets: Secrets<Tx>,
  provider: ProviderRow,
  options: ProviderNetwork & { actor: Actor },
): Promise<RoutedModel> {
  const apiKey = await secrets.get(tx, { workspaceId: provider.workspaceId, name: providerSecretName(provider.id), actor: options.actor });
  let client: LlmClient;
  try {
    client = createProviderClient(
      { kind: provider.kind, baseUrl: provider.baseUrl, model: provider.model, apiKey },
      { guard: options.guard, fetch: options.fetch },
    );
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    client = failingClient(provider.model, err);
  }
  return { providerId: provider.id, model: provider.model, client };
}

/** A provider of the current workspace by id (RLS keeps other workspaces out), or null. */
export async function findProvider(tx: Tx, providerId: string): Promise<ProviderRow | null> {
  const [row] = await tx.select().from(llmProviders).where(eq(llmProviders.id, providerId));
  return row ?? null;
}
