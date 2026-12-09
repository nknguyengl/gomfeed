import { describe, expect, it } from 'vitest';
import { CreateIndustryRequest, Industry, IndustryProfile, IndustryProfileUpdate, IndustrySuggestion, LeadSettings, LeadSettingsInput, LlmRoutingInput, SuggestIndustryRequest } from '../src/index.ts';

const profile = {
  nameVi: 'In thiệp cưới',
  nameEn: 'Wedding invitations',
  leadDefinition: 'A couple or their family looking to order wedding invitations.',
  scoreCriteria: {
    realClient: 'The author orders for their own wedding.',
    budgetOrDeadline: 'A wedding date or a price per card.',
    serviceMatch: 'Printed or digital invitations.',
    detail: 'Quantity, style, date.',
  },
  defaultKeywords: ['thiệp cưới'],
  defaultServiceProfile: { services: ['Thiệp in'], tone: 'Thân thiện', notes: '' },
};

describe('industries', () => {
  it('parses a profile and refuses one out of bounds', () => {
    expect(IndustryProfile.parse(profile).nameEn).toBe('Wedding invitations');
    expect(IndustryProfile.safeParse({ ...profile, leadDefinition: 'short' }).success).toBe(false);
    expect(IndustryProfile.safeParse({ ...profile, defaultKeywords: Array.from({ length: 31 }, (_, i) => `kw${i}`) }).success).toBe(false);
    expect(IndustryProfile.safeParse({ ...profile, scoreCriteria: { ...profile.scoreCriteria, extra: 'x' } }).success).toBe(false);
  });

  it('carries an id and a status in the catalog', () => {
    const industry = Industry.parse({ ...profile, id: 'b1000000-0000-4000-8000-000000000001', status: 'pending' });
    expect(industry.status).toBe('pending');
    expect(Industry.safeParse({ ...industry, status: 'draft' }).success).toBe(false);
    expect(Industry.parse({ ...industry, status: 'retired' }).status).toBe('retired');
  });

  it('reads a service profile saved before the served area existed as serving anywhere', () => {
    expect(IndustryProfile.parse(profile).defaultServiceProfile.area).toBe('');
    expect(IndustryProfile.parse({ ...profile, defaultServiceProfile: { ...profile.defaultServiceProfile, area: ' Úc, Singapore ' } }).defaultServiceProfile.area).toBe('Úc, Singapore');
    expect(IndustryProfile.safeParse({ ...profile, defaultServiceProfile: { ...profile.defaultServiceProfile, area: 'x'.repeat(121) } }).success).toBe(false);
  });

  it('names the workspace industry in the lead settings, without topics', () => {
    const input = {
      industryId: null,
      keywords: [],
      minScore: 0.6,
      staleAfterHours: 72,
      serviceProfile: { services: [], tone: 'Lịch sự', notes: '' },
      assignmentRules: [],
    };
    expect(LeadSettingsInput.parse(input).industryId).toBeNull();
    expect(LeadSettingsInput.safeParse({ ...input, leadTopics: ['ai'] }).success).toBe(false);
    expect(LeadSettings.parse({ ...input, excludeKeywords: [], industry: null, siteUrl: null, language: 'vi', updatedAt: null }).industry).toBeNull();
    // Exclusions: left out of a save, the saved ones stay; each like a keyword.
    expect(LeadSettingsInput.parse(input).excludeKeywords).toBeUndefined();
    expect(LeadSettingsInput.parse({ ...input, excludeKeywords: [' tuyển nhân viên '] }).excludeKeywords).toEqual(['tuyển nhân viên']);
    expect(LeadSettingsInput.safeParse({ ...input, excludeKeywords: ['x'] }).success).toBe(false);
    expect(LeadSettingsInput.safeParse({ ...input, excludeKeywords: Array.from({ length: 51 }, (_, i) => `kw${i}`) }).success).toBe(false);
    expect(LeadSettings.safeParse({ ...input, industry: null, siteUrl: null, language: 'vi', updatedAt: null }).success).toBe(false);
    // The language of the reasons: left out of a save, the saved one stays; only Vietnamese and English.
    expect(LeadSettingsInput.parse(input).language).toBeUndefined();
    expect(LeadSettingsInput.parse({ ...input, language: 'en' }).language).toBe('en');
    expect(LeadSettingsInput.safeParse({ ...input, language: 'fr' }).success).toBe(false);
  });

  it('takes a description of 10 to 1000 characters to suggest from', () => {
    expect(SuggestIndustryRequest.parse({ description: '  Chụp ảnh cưới trọn gói  ' }).description).toBe('Chụp ảnh cưới trọn gói');
    expect(SuggestIndustryRequest.safeParse({ description: 'ngắn' }).success).toBe(false);
    expect(SuggestIndustryRequest.safeParse({ description: 'x'.repeat(1001) }).success).toBe(false);
  });

  it('takes a link instead of the description, or both', () => {
    expect(SuggestIndustryRequest.parse({ url: ' good.vn ' })).toEqual({ url: 'good.vn', description: undefined });
    expect(SuggestIndustryRequest.parse({ url: 'good.vn', description: '' }).description).toBeUndefined();
    expect(SuggestIndustryRequest.parse({ url: 'good.vn', description: 'ngắn' }).description).toBe('ngắn');
    expect(SuggestIndustryRequest.safeParse({}).success).toBe(false);
    expect(SuggestIndustryRequest.safeParse({ url: '' }).success).toBe(false);
    expect(SuggestIndustryRequest.safeParse({ url: 'x'.repeat(3000) }).success).toBe(false);
  });

  it('suggests exactly one of a catalog match and a new profile', () => {
    const match = Industry.parse({ ...profile, id: 'b1000000-0000-4000-8000-000000000001', status: 'approved' });
    const rest = {
      company: { name: 'Studio An', summary: 'Chụp ảnh cưới.', services: ['Album'], area: 'Hà Nội', customers: ['Cặp đôi sắp cưới'] },
      read: { kind: 'website', url: 'https://an.vn/', pages: 2, chars: 1800, problem: null },
      sources: [{ channel: 'threads', action: 'search', params: { q: 'chụp ảnh cưới', type: 'recent' }, why: 'Khách hỏi giá' }],
    };
    expect(IndustrySuggestion.safeParse({ match, proposal: null, reason: 'Khớp ngành có sẵn.', ...rest }).success).toBe(true);
    expect(IndustrySuggestion.safeParse({ match: null, proposal: profile, reason: 'Ngành mới.', ...rest }).success).toBe(true);
    expect(IndustrySuggestion.safeParse({ match, proposal: null, reason: '', leadSummaryVi: ' Thường là cặp đôi sắp cưới. ', ...rest }).data?.leadSummaryVi).toBe('Thường là cặp đôi sắp cưới.');
    expect(IndustrySuggestion.safeParse({ match, proposal: null, reason: '', leadSummaryVi: 'x'.repeat(601), ...rest }).success).toBe(false);
    expect(IndustrySuggestion.safeParse({ match: null, proposal: null, reason: '', ...rest }).success).toBe(false);
    expect(IndustrySuggestion.safeParse({ match, proposal: profile, reason: '', ...rest }).success).toBe(false);
    expect(IndustrySuggestion.safeParse({ match, proposal: null, reason: '', ...rest, read: { ...rest.read, problem: 'GONE' } }).success).toBe(false);
    expect(CreateIndustryRequest.safeParse({ profile }).success).toBe(true);
    expect(CreateIndustryRequest.safeParse({ profile, status: 'approved' }).success).toBe(false);
  });

  it('leaves the industry suggestion on the hub default when a routing save omits it', () => {
    const routes = { classify: null, detect: null, score: null, draft: null };
    expect(LlmRoutingInput.parse({ routes }).routes.suggest_industry).toBeNull();
  });

  it('reads a profile saved before exclude keywords existed as having none', () => {
    expect(IndustryProfile.parse(profile).defaultExcludeKeywords).toEqual([]);
    expect(IndustryProfile.parse({ ...profile, defaultExcludeKeywords: ['bên em nhận'] }).defaultExcludeKeywords).toEqual(['bên em nhận']);
    expect(IndustryProfile.safeParse({ ...profile, defaultExcludeKeywords: Array.from({ length: 31 }, (_, i) => `kw ${i}`) }).success).toBe(false);
  });

  it('takes exclude keywords of two words or more only, since one word also keeps buyers out', () => {
    expect(IndustryProfile.safeParse({ ...profile, defaultExcludeKeywords: ['bán'] }).success).toBe(false);
    expect(IndustryProfileUpdate.safeParse({ ...profile, defaultExcludeKeywords: ['  tuyển  '] }).success).toBe(false);
    expect(LeadSettingsInput.safeParse({ keywords: [], excludeKeywords: ['bán'], minScore: 0.6, staleAfterHours: 72, industryId: null, serviceProfile: { services: [], tone: 'Lịch sự', notes: '' }, assignmentRules: [] }).error?.issues[0]?.path).toEqual(['excludeKeywords', 0]);
    // A single keyword is still fine where it only lets posts in.
    expect(IndustryProfile.parse({ ...profile, defaultKeywords: ['in'], defaultExcludeKeywords: ['tuyển  thợ in'] }).defaultExcludeKeywords).toEqual(['tuyển  thợ in']);
  });

  it('takes optional answers on the buyers\' words, blank ones as none', () => {
    const parsed = SuggestIndustryRequest.parse({ description: 'In hộp giấy theo yêu cầu', buyerWords: ' cần in hộp ', notBuyers: '' });
    expect(parsed).toMatchObject({ buyerWords: 'cần in hộp', notBuyers: undefined });
    expect(SuggestIndustryRequest.parse({ description: 'In hộp giấy theo yêu cầu' }).buyerWords).toBeUndefined();
    expect(SuggestIndustryRequest.safeParse({ description: 'In hộp giấy theo yêu cầu', notBuyers: 'x'.repeat(501) }).success).toBe(false);
    // The answers alone are not enough to suggest from.
    expect(SuggestIndustryRequest.safeParse({ buyerWords: 'cần in hộp gấp ngay hôm nay' }).success).toBe(false);
  });
});
