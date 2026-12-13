import { latestAssetUrl } from '@gomfeed/web-kit/desktop-download';
import { describe, expect, it } from 'vitest';

import { downloadTarget, statsPlace } from './download-target';

describe('downloadTarget', () => {
  it('names the app a release link downloads', () => {
    expect(downloadTarget(latestAssetUrl('mac'))).toBe('mac');
    expect(downloadTarget(latestAssetUrl('windows'))).toBe('windows');
  });

  it('gives nothing for the checksums, other hosts and other links', () => {
    expect(downloadTarget(latestAssetUrl('checksums'))).toBeUndefined();
    expect(downloadTarget('https://example.com/latest/download/Gomfeed-universal.dmg')).toBeUndefined();
    expect(downloadTarget('https://gomfeed.com/download/')).toBeUndefined();
    expect(downloadTarget('not a url')).toBeUndefined();
  });
});

describe('statsPlace', () => {
  it('reads the nearest known place around an element', () => {
    document.body.innerHTML = '<div data-stats-place="footer"><p><a id="in">x</a></p></div><a id="out">y</a><div data-stats-place="nav"><a id="odd">z</a></div>';
    expect(statsPlace(document.getElementById('in')!)).toBe('footer');
    expect(statsPlace(document.getElementById('out')!)).toBeUndefined();
    expect(statsPlace(document.getElementById('odd')!)).toBeUndefined();
  });
});
