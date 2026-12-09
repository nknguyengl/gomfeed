import { type Channel, Item, type Topic, ItemVersionList } from '@gomfeed/contracts';

import { SOURCE_ID } from './sources';
import { ago, fixtureId, ID_PREFIX } from './workspace';

type SourceKey = keyof typeof SOURCE_ID;

interface Post {
  channel: Channel;
  source: SourceKey;
  author: string | null;
  text: string;
  topics: Topic[] | null;
  /** When the agent first stored it, in minutes before the fixture clock. */
  seen: number;
  /** How long before it was seen the post was published; null: the feed gave no date. */
  age: number | null;
  edits?: number;
}

/** Posts the leads point at, keyed so a lead names its post instead of an index. */
const LEAD_POSTS = {
  minhTran: {
    channel: 'facebook',
    source: 'facebookFreelance',
    author: 'Minh Trần',
    text: 'Mình cần làm website bán hàng cho shop thời trang, có tích hợp VNPay và quản lý tồn kho. Ngân sách khoảng 25 triệu, cần xong trước Tết. Ai nhận được inbox mình nhé.',
    topics: [],
    seen: 12,
    age: 4,
  },
  devHunter: {
    channel: 'reddit',
    source: 'redditForhire',
    author: 'u/dev_hunter_demo',
    text: '[Hiring] Looking for a React Native developer to build a booking app for a small clinic chain. Budget $3–5k, about 6 weeks. DM with your portfolio.',
    topics: ['tech'],
    seen: 25,
    age: 15,
  },
  lanPham: {
    channel: 'instagram',
    source: 'instagramExplore',
    author: '@lanpham.demo',
    text: 'Đang tìm bạn dev làm landing page cho studio nail, có form đặt lịch và nhắc lịch qua Zalo. Ai có portfolio thì comment giúp mình nha.',
    topics: [],
    seen: 180,
    age: 20,
  },
  quangBuilds: {
    channel: 'x',
    source: 'xForYou',
    author: '@quang_demo',
    text: 'Need someone to wire Stripe and Supabase auth into our Next.js MVP this week. Paid, remote, async. Reply or DM.',
    topics: ['tech'],
    seen: 45,
    age: 6,
  },
  smallBiz: {
    channel: 'reddit',
    source: 'redditForhire',
    author: 'u/smallbiz_demo',
    text: 'Looking for someone to set up a simple inventory system for my bakery. Not sure what it should cost, open to suggestions.',
    topics: [],
    seen: 300,
    age: 60,
  },
  thuNguyen: {
    channel: 'facebook',
    source: 'facebookFeed',
    author: 'Thu Nguyễn',
    text: 'Công ty mình cần làm app Flutter quản lý kho cho 3 chi nhánh, đồng bộ với phần mềm kế toán đang dùng. Ai có kinh nghiệm thì nhắn tin cho mình nhé.',
    topics: [],
    seen: 480,
    age: 35,
  },
  techDaily: {
    channel: 'threads',
    source: 'threadsFeed',
    author: '@techdaily_demo',
    text: 'Top 10 công cụ AI mà dev nào cũng nên thử trong năm 2026. Lưu lại đọc dần nhé!',
    topics: ['ai', 'tech'],
    seen: 600,
    age: 90,
  },
  haiDo: {
    channel: 'facebook',
    source: 'facebookFreelance',
    author: 'Hải Đỗ',
    text: 'Cần thuê người làm web giới thiệu công ty xây dựng, khoảng 5 trang, có bản tiếng Anh. Cần gấp trong 2 tuần.',
    topics: [],
    seen: 60 * 26,
    age: 30,
  },
  anVo: {
    channel: 'threads',
    source: 'threadsWebsite',
    author: '@an.vo.demo',
    text: 'Shop mình bán đồ handmade, muốn có website nhỏ để nhận đơn thay vì chốt qua tin nhắn. Có bạn nào nhận làm giá sinh viên không?',
    topics: [],
    seen: 60 * 30,
    age: 45,
  },
  maiLe: {
    channel: 'x',
    source: 'xFollowing',
    author: '@maile_demo',
    text: "We're hiring a freelance designer and developer pair to rebuild our marketing site in Framer. Three to four weeks, budget flexible.",
    topics: [],
    seen: 60 * 50,
    age: 120,
  },
  kevin: {
    channel: 'bluesky',
    source: 'blueskyHiring',
    author: 'kevin.demo.bsky.social',
    text: 'Hiring a part-time backend dev (Go, Postgres) for a fintech side project. Small stipend plus equity.',
    topics: null,
    seen: 56,
    age: 200,
  },
  phuongAnh: {
    channel: 'facebook',
    source: 'facebookFeed',
    author: 'Phương Anh',
    text: 'Cần tìm team làm app đặt đồ ăn cho chuỗi 5 quán, có app riêng cho shipper và trang quản trị. Ưu tiên team ở TP.HCM.',
    topics: [],
    seen: 120,
    age: 10,
  },
  growthVn: {
    channel: 'x',
    source: 'xForYou',
    author: '@growth_demo',
    text: 'Cần người viết bot Telegram tự động trả lời khách và đẩy đơn vào Google Sheets, budget 5 triệu.',
    topics: ['tech'],
    seen: 90,
    age: 12,
  },
  indieMaker: {
    channel: 'reddit',
    source: 'redditFeed',
    author: 'u/indie_demo',
    text: 'Looking for a dev to build a small Chrome extension that saves job posts to Notion. Should be a weekend project for the right person.',
    topics: ['tech'],
    seen: 240,
    age: 25,
  },
  saigonSpa: {
    channel: 'instagram',
    source: 'instagramExplore',
    author: '@spa.demo',
    text: 'Spa mình cần web đặt lịch có thanh toán cọc online. Bạn nào làm được thì để lại liên hệ nhé.',
    topics: [],
    seen: 60 * 20,
    age: 40,
  },
  throwawayPm: {
    channel: 'reddit',
    source: 'redditForhire',
    author: 'u/throwaway_demo',
    text: 'An agency quoted us $40k for a Shopify store with a custom checkout. Is that reasonable, or should we look for a freelancer?',
    topics: [],
    seen: 60 * 72,
    age: 60,
  },
  anonymous: {
    channel: 'facebook',
    source: 'facebookFreelance',
    author: null,
    text: [
      'Chào cả nhà, mình đang chuẩn bị mở một trung tâm tiếng Anh nhỏ ở Thủ Đức và cần làm một hệ thống quản lý học viên.',
      'Yêu cầu gồm: đăng ký học thử, xếp lớp theo trình độ, điểm danh bằng mã QR, nhắc học phí qua Zalo và báo cáo doanh thu theo tháng.',
      'Phụ huynh cần xem được lịch học và nhận xét của giáo viên trên điện thoại.',
      'Mình chưa rõ nên làm web hay app, cũng chưa có ngân sách cụ thể, muốn nghe tư vấn trước.',
      'Bạn nào từng làm hệ thống tương tự thì cho mình xin vài dự án tham khảo và báo giá sơ bộ nhé. Cảm ơn mọi người rất nhiều!',
    ].join(' '),
    topics: null,
    seen: 75,
    age: null,
    edits: 2,
  },
} satisfies Record<string, Post>;

export type LeadPostKey = keyof typeof LEAD_POSTS;

/** Posts no lead came from: news, chatter and ads the classifier labelled, or not. */
const OTHER_POSTS: Post[] = [
  { channel: 'x', source: 'xForYou', author: '@ml_demo', text: 'A new open-weights model just topped the coding leaderboard. Benchmarks and caveats in the thread.', topics: ['ai'], seen: 5, age: 30 },
  { channel: 'reddit', source: 'redditFeed', author: 'u/vn_demo', text: 'Thảo luận: chính sách thuế mới với hộ kinh doanh online từ năm 2027 sẽ ảnh hưởng thế nào đến người bán nhỏ?', topics: ['politics'], seen: 33, age: 120 },
  { channel: 'instagram', source: 'instagramExplore', author: '@cafe.demo', text: 'Khai trương chi nhánh mới ở Thảo Điền, giảm 30% toàn menu trong tuần đầu tiên!', topics: [], seen: 70, age: 15 },
  { channel: 'threads', source: 'threadsFeed', author: '@hoang.demo', text: 'Vừa chuyển dự án từ Vite sang Next 16, build nhanh hơn hẳn mà cấu hình gọn hơn nhiều.', topics: ['tech'], seen: 100, age: 18 },
  { channel: 'facebook', source: 'facebookFeed', author: 'Tuấn Lê', text: 'Ai có kinh nghiệm chạy quảng cáo cho ngành bất động sản không, chia sẻ giúp mình với.', topics: [], seen: 140, age: 40 },
  { channel: 'x', source: 'xFollowing', author: '@saas_demo', text: 'Pricing pages that show the annual price first convert worse for SMB buyers. Data from 40 launches.', topics: ['tech'], seen: 160, age: 60 },
  { channel: 'reddit', source: 'redditForhire', author: 'u/fullstack_demo', text: '[For Hire] Full-stack developer, 6 years of React and Node. Available for contract work from December.', topics: ['tech'], seen: 210, age: 30 },
  { channel: 'threads', source: 'threadsWebsite', author: '@ngoc.demo', text: 'Có nên tự làm website bằng công cụ kéo thả hay thuê người làm luôn cho đỡ mất thời gian?', topics: [], seen: 260, age: 75 },
  { channel: 'bluesky', source: 'blueskyHiring', author: 'ana.demo.bsky.social', text: 'My team is hiring two senior frontend engineers, fully remote within EU time zones.', topics: ['tech'], seen: 56, age: 300 },
  { channel: 'facebook', source: 'facebookFreelance', author: 'Quỳnh Hoa', text: 'Nhận thiết kế logo và bộ nhận diện thương hiệu, giá ưu đãi cho shop mới mở.', topics: [], seen: 400, age: 50 },
];

const CHANNEL_SOURCES: Record<Channel, SourceKey[]> = {
  x: ['xForYou', 'xFollowing'],
  facebook: ['facebookFeed', 'facebookFreelance'],
  reddit: ['redditFeed', 'redditForhire'],
  instagram: ['instagramExplore'],
  threads: ['threadsFeed', 'threadsWebsite'],
  bluesky: ['blueskyHiring'],
  forum: [],
  youtube: [],
  tiktok: [],
};

const FILLER_TEXTS: [string, Topic[] | null][] = [
  ['Chia sẻ kinh nghiệm quản lý dự án phần mềm cho team nhỏ dưới 5 người.', ['tech']],
  ['Tổng hợp tin công nghệ tuần này: chip mới, cập nhật hệ điều hành và vài vụ gọi vốn.', ['tech']],
  ['Mọi người dùng công cụ AI nào để viết nội dung bán hàng?', ['ai']],
  ['Cần tư vấn chọn nền tảng làm app đặt lịch cho phòng khám nha khoa.', ['tech']],
  ['Bình luận về dự thảo luật dữ liệu cá nhân mới.', ['politics']],
  ['Looking for feedback on my landing page before launch.', null],
  ['Our team open-sourced the internal tool we use to track invoices.', ['tech']],
  ['Có ai biết dịch vụ in ấn nhanh ở quận 7 không?', []],
];

/** Older posts, spread over forty days, so the list pages and every time range has rows. */
const FILLER: Post[] = Array.from({ length: 48 }, (_, n) => {
  const channel = (['facebook', 'x', 'reddit', 'threads', 'instagram', 'bluesky'] as const)[n % 6] ?? 'facebook';
  const sources = CHANNEL_SOURCES[channel];
  const [text, topics] = FILLER_TEXTS[n % FILLER_TEXTS.length] ?? ['', null];
  return {
    channel,
    source: sources[n % sources.length] ?? sources[0] ?? 'facebookFeed',
    author: n % 11 === 7 ? null : `${channel === 'reddit' ? 'u/' : '@'}member_${(n * 37) % 900}`,
    text,
    topics,
    seen: 60 * 30 + n * 60 * 19,
    age: n % 9 === 4 ? null : 30 + (n % 5) * 20,
  };
});

const NATIVE_PREFIX: Record<Channel, string> = {
  facebook: 'fb',
  threads: 'th',
  reddit: 't3_',
  x: '18',
  instagram: 'ig',
  bluesky: 'at',
  forum: 'otofun:',
  youtube: 'Ugx',
  tiktok: '758',
};

function postUrl(channel: Channel, nativeId: string): string {
  switch (channel) {
    case 'facebook':
      return `https://www.facebook.com/groups/freelance-vn/posts/${nativeId}`;
    case 'threads':
      return `https://www.threads.net/post/${nativeId}`;
    case 'reddit':
      return `https://www.reddit.com/comments/${nativeId}`;
    case 'x':
      return `https://x.com/i/status/${nativeId}`;
    case 'instagram':
      return `https://www.instagram.com/p/${nativeId}`;
    case 'bluesky':
      return `https://bsky.app/profile/post/${nativeId}`;
    case 'forum':
      return `https://www.otofun.net/threads/${nativeId}/`;
    case 'youtube':
      return `https://www.youtube.com/watch?v=video&lc=${nativeId}`;
    case 'tiktok':
      return `https://www.tiktok.com/video/${nativeId}`;
  }
}

function toItem(post: Post, n: number): Item {
  const nativeId = `${NATIVE_PREFIX[post.channel]}${(9_100_000 + n * 7_919).toString()}`;
  const firstSeenAt = ago(post.seen);
  return Item.parse({
    id: fixtureId(ID_PREFIX.item, n),
    rev: 1 + (post.edits ?? 0) + (post.topics ? 1 : 0),
    channel: post.channel,
    nativeId,
    url: postUrl(post.channel, nativeId),
    author: post.author,
    text: post.text,
    postedAt: post.age === null ? null : ago(post.seen + post.age),
    firstSeenAt,
    lastSeenAt: ago(Math.max(post.seen - 30, 0)),
    topics: post.topics,
    versionCount: post.edits ?? 0,
    industryMatch: post.topics === null ? null : false,
  });
}

const leadEntries = Object.entries(LEAD_POSTS) as [LeadPostKey, Post][];
const allPosts: Post[] = [...leadEntries.map(([, post]) => post), ...OTHER_POSTS, ...FILLER];
const built = allPosts.map((post, index) => ({ item: toItem(post, index + 1), source: SOURCE_ID[post.source] }));

/**
 * Every stored post, newest first, as `GET /items` orders them. The classifier found the two
 * newest matching the workspace's industry.
 */
export const ITEMS: readonly Item[] = built
  .map((entry) => entry.item)
  .sort((a, b) => b.firstSeenAt.localeCompare(a.firstSeenAt) || b.id.localeCompare(a.id))
  .map((item, index) => (index < 2 && item.topics !== null ? { ...item, industryMatch: true } : item));

/** The source that read each item, for the `sourceId` filter. */
export const ITEM_SOURCE: ReadonlyMap<string, string> = new Map(built.map((entry) => [entry.item.id, entry.source]));

const HOUR = 3_600_000;

/** The earlier texts of each edited item, newest first: the post as it read before each edit. */
export const ITEM_VERSIONS: ReadonlyMap<string, ItemVersionList> = new Map(
  ITEMS.filter((item) => item.versionCount > 0).map((item) => [
    item.id,
    ItemVersionList.parse({
      items: Array.from({ length: item.versionCount }, (_, i) => ({
        text: item.text.slice(0, Math.max(20, Math.floor(item.text.length * (0.8 - i * 0.2)))),
        seenAt: new Date(Date.parse(item.lastSeenAt) - (i + 1) * HOUR).toISOString(),
      })),
    }),
  ]),
);

/** The item behind each lead. */
export const LEAD_ITEM: Readonly<Record<LeadPostKey, Item>> = Object.fromEntries(
  leadEntries.map(([key], index) => {
    const entry = built[index];
    if (!entry) throw new Error(`No item for lead post ${key}`);
    return [key, entry.item];
  }),
) as Record<LeadPostKey, Item>;
