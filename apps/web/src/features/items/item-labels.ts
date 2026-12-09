import type { Item } from '@gomfeed/contracts';

/** The post's author, or the given word for "anonymous" when the channel does not name one. */
export const authorOf = (item: Pick<Item, 'author'>, anonymous: string): string => item.author ?? anonymous;
