import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearLocalDraft, localDraftStorageKey, readLocalDraft, writeLocalDraft } from './local-draft';

const KEY = { userId: 'u1', ws: 'ws1', leadId: 'lead1' };

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('local draft', () => {
  it('keeps the text per user, workspace and lead', () => {
    writeLocalDraft(KEY, { text: 'Chào anh', version: 3 });
    expect(localStorage.getItem('lead-draft:u1:ws1:lead1')).toBe('{"text":"Chào anh","version":3}');
    expect(readLocalDraft(KEY)).toEqual({ text: 'Chào anh', version: 3 });
    expect(readLocalDraft({ ...KEY, userId: 'u2' })).toBeNull();
    clearLocalDraft(KEY);
    expect(readLocalDraft(KEY)).toBeNull();
  });

  it('reads a corrupt or foreign value as no draft', () => {
    localStorage.setItem(localDraftStorageKey(KEY), 'not json');
    expect(readLocalDraft(KEY)).toBeNull();
    localStorage.setItem(localDraftStorageKey(KEY), JSON.stringify({ text: 'x', version: 0 }));
    expect(readLocalDraft(KEY)).toBeNull();
    localStorage.setItem(localDraftStorageKey(KEY), JSON.stringify({ text: 'x', version: 2, extra: true }));
    expect(readLocalDraft(KEY)).toBeNull();
  });

  it('never throws when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(readLocalDraft(KEY)).toBeNull();
    expect(() => writeLocalDraft(KEY, { text: 'x', version: 1 })).not.toThrow();
    expect(() => clearLocalDraft(KEY)).not.toThrow();
  });
});
