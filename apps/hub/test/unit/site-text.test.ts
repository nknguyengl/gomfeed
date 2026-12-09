import { describe, expect, it } from 'vitest';
import {
  checkSiteUrl,
  cleanMarkdown,
  decodeHtmlEntities,
  mergePages,
  openGraph,
  pickSubpages,
  textChars,
} from '../../src/modules/leads/domain/site-text.ts';

describe('checkSiteUrl', () => {
  it('adds https to a bare domain and drops the fragment', () => {
    expect(checkSiteUrl('  sackim.com ')).toEqual({ kind: 'website', url: 'https://sackim.com/' });
    expect(checkSiteUrl('http://www.pos365.vn/dich-vu#top')).toEqual({ kind: 'website', url: 'http://www.pos365.vn/dich-vu' });
  });

  it('turns an international domain into its ASCII form', () => {
    const url = checkSiteUrl('https://inấnlvc.vn')?.url;
    expect(url).toMatch(/^https:\/\/xn--[a-z0-9-]+\.vn\/$/);
  });

  it.each([
    ['empty', ''],
    ['spaces inside', 'sac kim.com'],
    ['another scheme', 'ftp://sackim.com'],
    ['javascript', 'javascript:alert(1)'],
    ['credentials', 'https://user:pass@sackim.com'],
    ['IPv4', 'http://127.0.0.1:3300'],
    ['IPv4 in hex', 'http://0x7f.1/'],
    ['IPv6', 'http://[::1]/'],
    ['localhost', 'http://localhost:3000'],
    ['no dot', 'http://intranet/'],
    ['private suffix', 'https://hub.internal'],
    ['too long', `https://sackim.com/${'a'.repeat(500)}`],
  ])('refuses %s', (_name, input) => {
    expect(checkSiteUrl(input)).toBeNull();
  });

  it('recognizes fanpage links and rebuilds them on www.facebook.com', () => {
    expect(checkSiteUrl('https://m.facebook.com/examplespa.vn?ref=share')).toEqual({ kind: 'facebook_page', url: 'https://www.facebook.com/examplespa.vn' });
    expect(checkSiteUrl('fb.com/ExampleSpa')).toEqual({ kind: 'facebook_page', url: 'https://www.facebook.com/ExampleSpa' });
    expect(checkSiteUrl('https://web.facebook.com/profile.php?id=100083012345678')).toEqual({
      kind: 'facebook_page',
      url: 'https://www.facebook.com/profile.php?id=100083012345678',
    });
    expect(checkSiteUrl('https://www.facebook.com/p/Example-Spa-100064123456789/')).toEqual({
      kind: 'facebook_page',
      url: 'https://www.facebook.com/profile.php?id=100064123456789',
    });
  });

  it.each([
    'https://www.facebook.com/',
    'https://www.facebook.com/groups/123456',
    'https://www.facebook.com/share/p/abc',
    'https://www.facebook.com/watch?v=1',
    'https://www.facebook.com/profile.php?id=abc',
    'https://www.facebook.com/p/no-id/',
    'https://www.facebook.com/a',
    'https://www.facebook.com/%E0%A4%A',
  ])('refuses the Facebook link %s that is not a page', (input) => {
    expect(checkSiteUrl(input)).toBeNull();
  });
});

describe('pickSubpages', () => {
  const home = 'https://www.sackim.com/';

  it('picks one page of each kind on the same site, at most three, in a fixed order', () => {
    const links = [
      'https://sackim.com/lien-he',
      'https://www.sackim.com/san-pham/hop-giay',
      'https://www.sackim.com/bang-gia',
      'https://www.sackim.com/gioi-thieu',
      'https://www.sackim.com/dich-vu-in-an',
    ];
    expect(pickSubpages(home, links)).toEqual([
      { label: 'Giới thiệu', url: 'https://www.sackim.com/gioi-thieu' },
      { label: 'Dịch vụ', url: 'https://www.sackim.com/dich-vu-in-an' },
      { label: 'Bảng giá', url: 'https://www.sackim.com/bang-gia' },
    ]);
  });

  it('skips other sites, queries, files, posts and the home page itself', () => {
    const links = [
      'https://other.vn/gioi-thieu',
      'https://www.sackim.com/gioi-thieu?lang=en',
      'https://www.sackim.com/about/profile.pdf',
      'https://www.sackim.com/blog/gioi-thieu-dich-vu',
      'https://www.sackim.com/',
      'mailto:hi@sackim.com',
      'not a url',
      'https://www.sackim.com/%E0%A4%A',
      'https://www.sackim.com/lien-he#form',
    ];
    expect(pickSubpages(home, links)).toEqual([{ label: 'Liên hệ', url: 'https://www.sackim.com/lien-he' }]);
  });
});

describe('cleanMarkdown and mergePages', () => {
  it('drops images, link targets, bare URLs and markup', () => {
    const markdown = '# In ấn **Sắc Kim**\n\n![logo](https://cdn.x/logo.png)\n- [Hộp giấy](https://sackim.com/hop) cao cấp\n\nXem https://sackim.com/x\n---\n|a|';
    expect(cleanMarkdown(markdown)).toEqual(['In ấn Sắc Kim', 'Hộp giấy cao cấp', 'Xem']);
  });

  it('labels each page, puts the home title first and drops repeated lines', () => {
    const text = mergePages([
      { label: 'Trang chủ', title: 'Sắc Kim', description: 'In hộp giấy', markdown: 'Menu\nIn hộp giấy theo yêu cầu' },
      { label: 'Giới thiệu', markdown: 'Menu\nThành lập 2010' },
    ]);
    expect(text).toBe('[Trang chủ]\nSắc Kim\nIn hộp giấy\nMenu\nIn hộp giấy theo yêu cầu\n\n[Giới thiệu]\nThành lập 2010');
  });

  it('cuts to the limit, the home page keeping the largest share', () => {
    const long = (word: string) => Array.from({ length: 400 }, (_, i) => `${word} ${i}`).join('\n');
    const text = mergePages(
      [
        { label: 'Trang chủ', markdown: long('home') },
        { label: 'Giới thiệu', markdown: long('about') },
        { label: 'Dịch vụ', markdown: long('service') },
      ],
      3000,
    );
    expect(text.length).toBeLessThanOrEqual(3000);
    const [home, about, service] = text.split('\n\n');
    expect(home!.length).toBeGreaterThan(about!.length);
    expect(about!.length).toBeLessThanOrEqual(750);
    expect(service!.startsWith('[Dịch vụ]')).toBe(true);
  });

  it('counts letters and digits only, not labels or symbols', () => {
    expect(textChars('[Trang chủ]\n*** --- !!!\nSắc Kim 2010')).toBe('Sắc Kim 2010'.length);
  });
});

describe('openGraph', () => {
  it('reads and decodes og:title and og:description', () => {
    const head =
      '<head><meta property="og:title" content="L&#xe2;m Spa" /><meta name="description" content="x">' +
      '<meta content="ignored" property="og:image"><meta property="og:description" content="Spa &amp; massage, Qu&#7853;n 7. 1.234 ng&#x1b0;&#x1edd;i theo d&#xf5;i" /></head>';
    expect(openGraph(head)).toEqual({ title: 'Lâm Spa', description: 'Spa & massage, Quận 7. 1.234 người theo dõi' });
  });

  it('gives null for missing tags and keeps unknown entities', () => {
    expect(openGraph('<head></head>')).toEqual({ title: null, description: null });
    expect(decodeHtmlEntities('a &bogus; b &#0; c')).toBe('a &bogus; b &#0; c');
  });
});
