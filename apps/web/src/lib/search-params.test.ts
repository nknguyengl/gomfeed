import { createSerializer } from 'nuqs/server';
import { describe, expect, it } from 'vitest';

import {
  assigneeParser,
  channelParser,
  enabledParser,
  itemsSearchParams,
  leadsSearchParams,
  leadStatusParser,
  minScoreParser,
  newSheetParser,
  searchParser,
  selectedParser,
  sinceCutoff,
  sinceParser,
  stageParser,
  topicParser,
} from './search-params';

// What a component reads for a raw URL value: the parsed value, or the default when it does not parse.
const read = <T,>(parser: { parseServerSide: (value: string | undefined) => T }, raw: string | undefined) =>
  parser.parseServerSide(raw);

describe('URL parsers', () => {
  it('read search text, empty by default', () => {
    expect(read(searchParser, 'nhà đất')).toBe('nhà đất');
    expect(read(searchParser, undefined)).toBe('');
  });

  it('keep only contract values for channel and topic', () => {
    expect(read(channelParser, 'facebook')).toBe('facebook');
    expect(read(channelParser, 'zalo')).toBeNull();
    expect(read(topicParser, 'politics')).toBe('politics');
    expect(read(topicParser, 'app_request')).toBeNull();
    expect(read(topicParser, 'sports')).toBeNull();
  });

  it('fall back to the default for an unknown stage, since or enabled value', () => {
    expect(read(stageParser, 'pending')).toBe('pending');
    expect(read(stageParser, 'drafted')).toBe('all');
    expect(read(sinceParser, '7d')).toBe('7d');
    expect(read(sinceParser, '1h')).toBe('all');
    expect(read(enabledParser, 'off')).toBe('off');
    expect(read(enabledParser, 'yes')).toBe('any');
  });

  it('read the add-source flag and the selected row', () => {
    expect(read(newSheetParser, 'true')).toBe(true);
    expect(read(newSheetParser, 'nope')).toBe(false);
    expect(read(selectedParser, '17000000-0000-4000-8000-000000000001')).toBe('17000000-0000-4000-8000-000000000001');
    expect(read(selectedParser, '1E000000-0000-4000-8000-00000000000A')).toBe('1e000000-0000-4000-8000-00000000000a');
    expect(read(selectedParser, '..%2F..%2Fmembers')).toBeNull();
    expect(read(selectedParser, 'itm_1')).toBeNull();
    expect(read(selectedParser, undefined)).toBeNull();
  });

  it('read the lead filters the hub takes, dropping anything else', () => {
    expect(read(leadStatusParser, 'pending_approval')).toBe('pending_approval');
    expect(read(leadStatusParser, 'pending')).toBeNull();
    expect(read(assigneeParser, 'me')).toBe('me');
    expect(read(assigneeParser, 'none')).toBe('none');
    expect(read(assigneeParser, 'E0000000-0000-4000-8000-000000000002')).toBe('e0000000-0000-4000-8000-000000000002');
    expect(read(assigneeParser, 'somebody')).toBeNull();
    expect(read(minScoreParser, '0.6')).toBe(0.6);
    expect(read(minScoreParser, '0')).toBe(0);
    expect(read(minScoreParser, '2')).toBeNull();
    expect(read(minScoreParser, 'abc')).toBeNull();
    // An empty value is no minimum, not zero.
    expect(read(minScoreParser, '')).toBeNull();
  });

  it('push a history entry only for the selected row and the add-source sheet', () => {
    expect(selectedParser.history).toBe('push');
    expect(newSheetParser.history).toBe('push');
    expect(searchParser.history).toBe('replace');
  });
});

describe('URL serialization', () => {
  const leadsUrl = createSerializer(leadsSearchParams);
  const itemsUrl = createSerializer(itemsSearchParams);

  it('leaves default values out of the URL', () => {
    expect(leadsUrl('/leads', { status: null, assignee: null, minScore: null, lead: null })).toBe('/leads');
    expect(itemsUrl('/items', { since: 'all' })).toBe('/items');
  });

  it('writes non-default values', () => {
    expect(leadsUrl('/leads', { status: 'drafted', assignee: 'me', minScore: 0.6 })).toBe('/leads?status=drafted&assignee=me&minScore=0.6');
    expect(itemsUrl('/items', { channel: 'reddit', since: '24h', item: 'itm_9' })).toBe(
      '/items?channel=reddit&since=24h&item=itm_9',
    );
  });
});

describe('sinceCutoff', () => {
  const now = Date.UTC(2026, 10, 28, 7, 0, 0);

  it('counts back from now for a preset', () => {
    expect(sinceCutoff('24h', now)?.toISOString()).toBe('2026-11-27T07:00:00.000Z');
    expect(sinceCutoff('7d', now)?.toISOString()).toBe('2026-11-21T07:00:00.000Z');
  });

  it('has no cut-off for all', () => {
    expect(sinceCutoff('all', now)).toBeNull();
  });
});
