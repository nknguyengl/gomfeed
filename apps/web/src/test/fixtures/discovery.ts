import { SystemGroupCandidate, SystemGroupSearch } from '@gomfeed/contracts';

import { INDUSTRY } from './settings';
import { PROPOSED_INDUSTRY_ID } from './system';
import { ago } from './workspace';

// The group finder's work: a group admitted for the catalog industry and rejected for the proposed
// one, a group found in a feed still to probe, one it could not read; three web searches, one failed.

const score = (buyerPosts: number, verdict: 'admitted' | 'rejected', minutes: number, industryId: string = INDUSTRY.id, industry: string = INDUSTRY.nameVi) => ({
  industryId,
  industry,
  kind: 'probe' as const,
  buyerPosts,
  sampleSize: 20,
  newPosts: null,
  verdict,
  reason: `${buyerPosts}/20 bài hỏi mua`,
  scoredAt: ago(minutes),
});

export const GROUP_CANDIDATES: SystemGroupCandidate[] = SystemGroupCandidate.array().parse([
  {
    key: 'thuephanmem.demo',
    title: 'Thuê làm phần mềm, web, app',
    state: 'probed',
    foundBy: 'search',
    probeCount: 1,
    lastProbedAt: ago(60 * 3),
    createdAt: ago(60 * 5),
    scores: [score(6, 'admitted', 60 * 3), score(1, 'rejected', 60 * 2, PROPOSED_INDUSTRY_ID, 'Chụp ảnh cưới')],
  },
  { key: 'freelancerit.demo', title: 'Freelancer IT Việt Nam', state: 'new', foundBy: 'feed', probeCount: 0, lastProbedAt: null, createdAt: ago(60 * 26), scores: [] },
  {
    key: '1234567890',
    title: null,
    state: 'unreadable',
    foundBy: 'search',
    probeCount: 2,
    lastProbedAt: ago(60 * 30),
    createdAt: ago(60 * 24 * 3),
    scores: [],
  },
]);

export const GROUP_SEARCHES: SystemGroupSearch[] = SystemGroupSearch.array().parse([
  { industryId: INDUSTRY.id, industry: INDUSTRY.nameVi, query: 'nhóm thuê làm website', engine: 'brave', ok: true, errorCode: null, resultCount: 8, searchedAt: ago(60 * 5) },
  { industryId: INDUSTRY.id, industry: INDUSTRY.nameVi, query: 'hội tìm đội làm app', engine: 'brave', ok: false, errorCode: 'RATE_LIMITED', resultCount: 0, searchedAt: ago(60 * 5 + 1) },
  { industryId: PROPOSED_INDUSTRY_ID, industry: 'Chụp ảnh cưới', query: 'nhóm chụp ảnh cưới', engine: 'brave', ok: true, errorCode: null, resultCount: 3, searchedAt: ago(60 * 24) },
]);
