import {
  DiscordIntegration,
  type PutDiscordIntegration,
  type PutTelegramIntegration,
  type PutZaloIntegration,
  TelegramIntegration,
  ZaloIntegration,
} from '@gomfeed/contracts';

import type { HubFetcher } from './fetcher';
import { NoContent, wsHub } from './request';

// Every call needs `secret:manage`. No answer ever carries a bot token, only its last four characters.

/** `GET /api/w/:ws/integrations/telegram` */
export const getTelegramIntegration = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/integrations/telegram', TelegramIntegration, signal);

/** `PUT /api/w/:ws/integrations/telegram`: the hub checks the token with Telegram first. */
export const saveTelegramIntegration = (fetcher: HubFetcher, ws: string, input: PutTelegramIntegration) =>
  wsHub(fetcher, ws).put('/integrations/telegram', TelegramIntegration, input);

/** `DELETE /api/w/:ws/integrations/telegram`: removes the bot and every member's Telegram link. */
export const removeTelegramIntegration = (fetcher: HubFetcher, ws: string) => wsHub(fetcher, ws).del('/integrations/telegram', NoContent);

/** `GET /api/w/:ws/integrations/discord` */
export const getDiscordIntegration = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/integrations/discord', DiscordIntegration, signal);

/** `PUT /api/w/:ws/integrations/discord`: the hub checks the token with Discord first. */
export const saveDiscordIntegration = (fetcher: HubFetcher, ws: string, input: PutDiscordIntegration) =>
  wsHub(fetcher, ws).put('/integrations/discord', DiscordIntegration, input);

/** `DELETE /api/w/:ws/integrations/discord`: removes the bot and every member's Discord link. */
export const removeDiscordIntegration = (fetcher: HubFetcher, ws: string) => wsHub(fetcher, ws).del('/integrations/discord', NoContent);

/** `GET /api/w/:ws/integrations/zalo` */
export const getZaloIntegration = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) => wsHub(fetcher, ws).get('/integrations/zalo', ZaloIntegration, signal);

/** `PUT /api/w/:ws/integrations/zalo`: the hub checks the token with Zalo first. */
export const saveZaloIntegration = (fetcher: HubFetcher, ws: string, input: PutZaloIntegration) => wsHub(fetcher, ws).put('/integrations/zalo', ZaloIntegration, input);

/** `DELETE /api/w/:ws/integrations/zalo`: removes the bot and every member's Zalo link. */
export const removeZaloIntegration = (fetcher: HubFetcher, ws: string) => wsHub(fetcher, ws).del('/integrations/zalo', NoContent);
