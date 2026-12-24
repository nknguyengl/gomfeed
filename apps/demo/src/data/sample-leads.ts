import {
  Channel,
  type ErrorCode,
  Item,
  Lead,
  LeadDetail,
  type LeadEvent,
  type LeadEventKind,
  type LeadStatus,
  type MemberId,
  type OutreachPostState,
  SCORE_WEIGHTS,
  type ScoreBreakdown,
} from '@gomfeed/contracts';

import { ME, sampleId, TEAMMATE } from './ids';
import { ACCOUNT_OF, SOURCE, type SourceKey } from './sample-sources';

const MINUTE = 60_000;
const HOUR = 60;
const DAY = 24 * HOUR;

interface LeadSpec {
  source: SourceKey;
  author: string;
  text: string;
  /** Minutes before the page opened: when the post was read. */
  seen: number;
  /** Minutes between the post and its reading. */
  age: number;
  status: LeadStatus;
  /** Real client, budget or deadline, service match, detail and freshness, each in [0, 1]. */
  scores: [number, number, number, number, number];
  reason: string;
  draft?: string;
  assignee?: MemberId;
  /** Minutes from the reading to the lead's last change. */
  span: number;
  error?: [ErrorCode, string];
}

/**
 * The sample leads: shops and offices of many trades asking for a website or an app. Every person,
 * business and post is made up, and no text carries a phone number, an email or a link.
 */
const SPECS: readonly LeadSpec[] = [
  {
    source: 'restaurants',
    author: 'Chị Hạnh (quán mẫu)',
    text: 'Quán lẩu nhà mình có 3 chi nhánh, đang cần làm website có đặt bàn và xem thực đơn theo từng chi nhánh. Ngân sách khoảng 30 triệu, muốn chạy được trước cuối tháng. Bên nào làm rồi cho mình xem mẫu với ạ.',
    seen: 8,
    age: 5,
    status: 'pending_approval',
    scores: [1, 0.95, 0.95, 0.85, 1],
    reason: 'Chủ chuỗi quán lẩu cần website đặt bàn, có ngân sách và hạn rõ ràng.',
    draft: 'Chào chị Hạnh, bên em chuyên làm website cho quán ăn, có đặt bàn theo từng chi nhánh và thực đơn tự sửa được. Mức 30 triệu và hạn cuối tháng là vừa. Em gửi chị vài mẫu để xem trước nhé?',
    span: 3,
  },
  {
    source: 'spas',
    author: 'Linh (spa mẫu)',
    text: 'Spa mình đang ghi lịch khách bằng sổ, hay bị trùng giờ. Muốn tìm bên làm app hoặc web đặt lịch, tự nhắc khách trước 1 ngày. Mọi người giới thiệu giúp mình.',
    seen: 26,
    age: 12,
    status: 'pending_approval',
    scores: [1, 0.4, 0.95, 0.85, 0.95],
    reason: 'Chủ spa cần phần mềm đặt lịch và nhắc lịch, mô tả rõ vấn đề đang gặp.',
    draft: 'Chào Linh, bên mình làm web đặt lịch cho spa: khách tự chọn giờ trống nên không bị trùng, và tự nhắc trước 1 ngày. Mình gửi bạn bản chạy thử để xem có hợp không nhé?',
    assignee: ME,
    span: 9,
  },
  {
    source: 'websiteSearch',
    author: '@tiembanh.mau',
    text: 'Cần làm website cho tiệm bánh kem, khách chọn mẫu rồi đặt cọc online được. Mình chưa có tên miền, nhờ tư vấn trọn gói giúp.',
    seen: 41,
    age: 9,
    status: 'pending_approval',
    scores: [0.95, 0.35, 1, 0.75, 0.95],
    reason: 'Tiệm bánh cần website nhận đặt bánh và đặt cọc, cần tư vấn trọn gói.',
    draft: 'Chào bạn, bên mình nhận trọn gói từ tên miền đến trang đặt bánh có đặt cọc online. Bạn cho mình xem vài mẫu bánh đang bán, mình phác thử trang chủ cho bạn xem trước nhé.',
    span: 14,
  },
  {
    source: 'appSearch',
    author: '@phongkham.mau',
    text: 'Phòng khám răng của gia đình mình muốn có app cho khách đặt lịch và xem lịch sử điều trị. Bạn nào từng làm cho phòng khám thì nhắn mình báo giá nhé.',
    seen: 75,
    age: 20,
    status: 'pending_approval',
    scores: [0.95, 0.3, 0.9, 0.8, 0.9],
    reason: 'Phòng khám răng cần app đặt lịch, đang xin báo giá.',
    draft: 'Chào bạn, app đặt lịch cho phòng khám nên làm trước phần đặt lịch và nhắc lịch, phần lịch sử điều trị thêm sau để dùng được sớm. Mình gửi bạn báo giá theo từng phần nhé?',
    assignee: TEAMMATE,
    span: 22,
  },
  {
    source: 'restaurants',
    author: 'Anh Tùng (cà phê mẫu)',
    text: 'Mình sắp mở quán cà phê sách, cần làm fanpage kèm một trang web nhỏ giới thiệu và nhận đặt chỗ nhóm. Khoảng 10 triệu đổ lại có làm được không ạ?',
    seen: 130,
    age: 30,
    status: 'pending_approval',
    scores: [0.95, 0.75, 0.85, 0.65, 0.85],
    reason: 'Quán cà phê sắp mở cần trang web nhỏ, có mức ngân sách.',
    draft: 'Chào anh Tùng, 10 triệu là đủ cho một trang giới thiệu quán và nhận đặt chỗ nhóm. Anh dự định mở cửa ngày nào để em xếp lịch cho kịp ạ?',
    span: 18,
  },
  {
    source: 'smallBusiness',
    author: 'u/homestay_mau',
    text: 'Looking for someone in Vietnam to build a small booking site for our 6-room homestay. Needs Vietnamese and English, and online deposits. Budget around $1,200.',
    seen: 170,
    age: 45,
    status: 'pending_approval',
    scores: [1, 0.85, 0.9, 0.85, 0.75],
    reason: 'Chủ homestay 6 phòng cần trang đặt phòng song ngữ, có ngân sách.',
    draft: 'Hi! A bilingual booking site with deposits for 6 rooms fits your budget. Could you share which dates you open bookings for? I can send a sample room page this week.',
    span: 25,
  },
  {
    source: 'spas',
    author: 'Studio Ánh (mẫu)',
    text: 'Bên mình chụp ảnh cưới, cần làm lại website vì trang cũ mở trên điện thoại rất chậm. Có sẵn hình, chỉ cần giao diện đẹp và mở nhanh.',
    seen: 55,
    age: 15,
    status: 'drafted',
    scores: [0.95, 0.2, 0.95, 0.7, 0.95],
    reason: 'Studio ảnh cưới muốn làm lại website cho nhanh hơn trên điện thoại.',
    draft: 'Chào bạn, trang ảnh cưới mở chậm thường do ảnh chưa nén. Bên mình làm lại giao diện và nén ảnh để mở nhanh trên điện thoại. Bạn gửi mình địa chỉ trang cũ để xem trước nhé?',
    span: 6,
  },
  {
    source: 'instagram',
    author: '@noithat.mau',
    text: 'Xưởng nội thất tìm bạn làm web catalogue sản phẩm, có lọc theo phòng và kích thước. Ưu tiên bạn nào ở miền Nam để gặp trực tiếp.',
    seen: 200,
    age: 60,
    status: 'drafted',
    scores: [0.9, 0.2, 0.95, 0.8, 0.8],
    reason: 'Xưởng nội thất cần web catalogue có bộ lọc.',
    draft: 'Chào xưởng, bên mình từng làm trang catalogue có lọc theo phòng và kích thước nên nắm khá rõ phần này. Mình ghé xưởng trao đổi trực tiếp được, tuần này bạn rảnh hôm nào ạ?',
    assignee: ME,
    span: 35,
  },
  {
    source: 'timeline',
    author: '@giasu_mau',
    text: 'Trung tâm tiếng Anh nhỏ cần phần mềm quản lý lớp, điểm danh và nhắc học phí. Khoảng 200 học viên. Có ai nhận không?',
    seen: 320,
    age: 25,
    status: 'drafted',
    scores: [0.95, 0.25, 0.85, 0.85, 0.8],
    reason: 'Trung tâm tiếng Anh cần phần mềm quản lý lớp cho 200 học viên.',
    draft: 'Chào bạn, quy mô 200 học viên thì nên bắt đầu với điểm danh và nhắc học phí, hai phần này đỡ việc nhất. Bên mình cho dùng thử với một lớp trước rồi mới làm tiếp nhé?',
    span: 16,
  },
  {
    source: 'homestays',
    author: 'Bảo Ngọc (tour mẫu)',
    text: 'Công ty du lịch nhỏ của mình cần trang web bán tour trong ngày, khách đặt và nhận vé qua email. Ai có kinh nghiệm cho mình xin tư vấn.',
    seen: 15,
    age: 8,
    status: 'detected',
    scores: [0.95, 0.25, 0.95, 0.7, 1],
    reason: 'Công ty du lịch cần web bán tour trong ngày.',
    span: 1,
  },
  {
    source: 'hiring',
    author: 'xuongin-mau.example.com',
    text: 'Xưởng in nhỏ cần trang web cho khách tải file lên và nhận báo giá tự động. Chưa rõ chi phí khoảng bao nhiêu.',
    seen: 100,
    age: 40,
    status: 'drafted',
    scores: [0.9, 0.15, 0.85, 0.65, 0.85],
    reason: 'Xưởng in cần web nhận file và báo giá tự động.',
    draft: 'Chào xưởng, phần tải file và báo giá tự động làm được theo bảng giá có sẵn của xưởng. Bạn cho mình biết đang in những loại nào để ước lượng chi phí nhé.',
    span: 7,
  },
  {
    source: 'websiteSearch',
    author: '@phongtap.mau',
    text: 'Phòng gym mới mở, muốn làm website có đăng ký gói tập và lịch lớp yoga. Cần gấp trong 3 tuần tới.',
    seen: 380,
    age: 35,
    status: 'detected',
    scores: [0.95, 0.65, 0.95, 0.7, 0.8],
    reason: 'Phòng gym mới mở cần website trong 3 tuần.',
    span: 2,
  },
  {
    source: 'restaurants',
    author: 'Cô Sáu (đặc sản mẫu)',
    text: 'Nhà cô bán mắm và đồ khô miền Tây, muốn có trang bán hàng để con cháu quản lý giúp, có thu hộ COD. Làm đơn giản dễ dùng thôi.',
    seen: 540,
    age: 50,
    status: 'posted',
    scores: [0.95, 0.2, 0.9, 0.65, 0.7],
    reason: 'Cơ sở đặc sản cần trang bán hàng đơn giản có thu hộ.',
    draft: 'Dạ chào cô Sáu, bên con làm trang bán hàng chữ to, dễ bấm, có thu hộ COD. Con gửi cô xem thử một trang bán đồ khô để cô hình dung nhé.',
    assignee: ME,
    span: 48,
  },
  {
    source: 'timeline',
    author: '@garage_mau',
    text: 'Gara ô tô cần app nhắc khách bảo dưỡng theo số km, có quản lý phụ tùng. Báo giá giúp mình với.',
    seen: 700,
    age: 40,
    status: 'verified',
    scores: [0.95, 0.3, 0.9, 0.75, 0.65],
    reason: 'Gara cần app nhắc bảo dưỡng và quản lý phụ tùng.',
    draft: 'Chào bạn, phần nhắc bảo dưỡng theo số km bên mình làm được, có thể ước lượng từ lần ghé trước. Mình nhắn bạn bảng giá theo từng tính năng nhé.',
    assignee: TEAMMATE,
    span: 75,
  },
  {
    source: 'spas',
    author: 'Mỹ Duyên (shop mẫu)',
    text: 'Shop quần áo trẻ em của mình đang bán trên mạng xã hội, giờ muốn có website riêng, đồng bộ tồn kho với phần mềm bán hàng đang dùng.',
    seen: 860,
    age: 55,
    status: 'verified',
    scores: [0.95, 0.25, 0.95, 0.75, 0.6],
    reason: 'Shop đồ trẻ em cần website đồng bộ tồn kho.',
    draft: 'Chào chị Duyên, website đồng bộ được tồn kho nếu phần mềm đang dùng cho kết nối. Chị cho em biết tên phần mềm để em kiểm tra giúp nhé.',
    assignee: ME,
    span: 62,
  },
  {
    source: 'appSearch',
    author: '@nongtrai.mau',
    text: 'Nông trại rau sạch cần app cho khách đặt giỏ rau hằng tuần, tự gia hạn đơn. Có 80 khách quen rồi.',
    seen: 1000,
    age: 30,
    status: 'failed',
    scores: [0.95, 0.3, 0.9, 0.75, 0.6],
    reason: 'Nông trại rau cần app đặt giỏ rau định kỳ, đã có khách quen.',
    draft: 'Chào nông trại, đơn hằng tuần tự gia hạn là phần bên mình làm được, khách chỉ cần xác nhận một lần. Mình gửi bạn sơ đồ các bước đặt giỏ rau để góp ý nhé.',
    assignee: ME,
    error: ['BROWSER_OFFLINE', 'Chrome was closed on the machine that posts.'],
    span: 40,
  },
  {
    source: 'smallBusiness',
    author: 'u/kho_van_mau',
    text: 'Our small logistics team in Da Nang needs a simple dashboard to track 40 deliveries a day. Drivers would update status from their phones.',
    seen: 1180,
    age: 80,
    status: 'detected',
    scores: [0.9, 0.2, 0.8, 0.8, 0.5],
    reason: 'Đội giao hàng cần bảng theo dõi 40 đơn mỗi ngày.',
    span: 3,
  },
  {
    source: 'homestays',
    author: 'Anh Khoa (nhà đất mẫu)',
    text: 'Văn phòng nhà đất của mình cần web đăng tin cho thuê, lọc theo khu vực và giá. Có mẫu nào sẵn thì gửi mình xem.',
    seen: 1330,
    age: 70,
    status: 'posted',
    scores: [0.9, 0.2, 0.95, 0.65, 0.5],
    reason: 'Văn phòng nhà đất cần web đăng tin cho thuê.',
    draft: 'Chào anh Khoa, bên em có mẫu trang tin cho thuê lọc theo khu vực và giá, sửa lại theo màu của văn phòng là dùng được. Em gửi anh xem nhé.',
    assignee: TEAMMATE,
    span: 90,
  },
  {
    source: 'timeline',
    author: '@congcu_mau',
    text: 'Tổng hợp 10 mẫu website bán hàng đẹp để anh em tham khảo, lưu lại dùng dần nhé.',
    seen: DAY + 2 * HOUR,
    age: 120,
    status: 'skipped',
    scores: [0.05, 0, 0.25, 0.3, 0.45],
    reason: 'Bài tổng hợp mẫu website, không phải người cần làm.',
    span: 12,
  },
  {
    source: 'websiteSearch',
    author: '@nhakhoahoc.mau',
    text: 'Cần làm website bán khóa học vẽ cho trẻ em, có video và chia bài theo tuần. Dự kiến 15 triệu.',
    seen: DAY + 5 * HOUR,
    age: 65,
    status: 'verified',
    scores: [0.95, 0.8, 0.95, 0.7, 0.4],
    reason: 'Cần website bán khóa học, có ngân sách 15 triệu.',
    draft: 'Chào bạn, website khóa học có video chia theo tuần nằm trong mức 15 triệu. Mình gửi bạn trang học mẫu để xem cách các bài mở dần theo tuần nhé.',
    assignee: ME,
    span: 55,
  },
  {
    source: 'restaurants',
    author: 'Thành (bếp mẫu)',
    text: 'Bếp nấu tiệc tại nhà muốn có trang nhận đặt tiệc, khách chọn món rồi tự tính tiền. Tháng sau bắt đầu mùa tiệc nên cần sớm.',
    seen: 2 * DAY,
    age: 40,
    status: 'posted',
    scores: [0.95, 0.55, 0.9, 0.75, 0.3],
    reason: 'Bếp tiệc tại nhà cần trang nhận đặt tiệc trước mùa cao điểm.',
    draft: 'Chào anh Thành, trang đặt tiệc cho khách chọn món rồi tự tính tiền bên em làm trong khoảng 3 tuần, kịp trước mùa tiệc. Anh gửi em thực đơn để em dựng thử nhé.',
    assignee: TEAMMATE,
    span: 80,
  },
  {
    source: 'spas',
    author: 'Hội quảng cáo mẫu',
    text: 'Bên mình nhận thiết kế website giá rẻ, tặng tên miền năm đầu. Ai cần thì nhắn nhé.',
    seen: 2 * DAY + 3 * HOUR,
    age: 20,
    status: 'skipped',
    scores: [0, 0, 0.3, 0.3, 0.35],
    reason: 'Bài quảng cáo dịch vụ, không phải khách cần mua.',
    span: 4,
  },
  {
    source: 'homestays',
    author: 'Lan Anh (villa mẫu)',
    text: 'Đang tham khảo chi phí làm web cho 2 căn villa, chưa gấp, qua năm mới làm.',
    seen: 4 * DAY,
    age: 90,
    status: 'stale',
    scores: [0.75, 0.3, 0.85, 0.45, 0.05],
    reason: 'Đang tham khảo chi phí, chưa cần làm ngay.',
    draft: 'Chào chị Lan Anh, chi phí cho 2 căn villa tùy vào phần đặt phòng. Em gửi chị bảng giá để tham khảo trước, khi nào cần thì mình trao đổi tiếp nhé.',
    span: 2 * DAY,
  },
];

const leadId = (index: number) => sampleId('1ead', index + 1);
/** Every lead's id, in the order of the sample: the lead pages exported ahead of time. */
export const SAMPLE_LEAD_IDS: readonly string[] = SPECS.map((_, index) => leadId(index));

const CRITERIA = ['realClient', 'budgetOrDeadline', 'serviceMatch', 'detail', 'freshness'] as const;

/** Each made-up post lives at an address nobody can own: `*.example.com` is reserved for examples. */
const postUrl = (channel: Channel, n: number) => `https://${channel}.example.com/bai-viet/${n.toString()}`;

const APPROVED: readonly LeadStatus[] = ['posted', 'verified', 'failed'];
const POST_STATE: Partial<Record<LeadStatus, OutreachPostState>> = { posted: 'posted', verified: 'verified', failed: 'failed' };

/** The lead's history, oldest first, along the path its status implies. */
function historyOf(spec: LeadSpec, detectedAt: number): LeadEvent[] {
  const steps: [LeadEventKind, LeadStatus | null, LeadStatus, MemberId | null][] = [['detected', null, 'detected', null]];
  let status: LeadStatus = 'detected';
  const step = (kind: LeadEventKind, to: LeadStatus, actor: MemberId | null = null) => {
    steps.push([kind, status, to, actor]);
    status = to;
  };
  step('scored', 'detected');
  if (spec.draft) step('drafted', spec.status === 'drafted' ? 'drafted' : 'pending_approval');
  if (spec.assignee) step('claimed', status, spec.assignee);
  if (APPROVED.includes(spec.status)) {
    step('approved', 'approved', spec.assignee ?? ME);
    step('dispatched', 'dispatched');
  }
  if (spec.status === 'posted' || spec.status === 'verified') step('posted', 'posted');
  if (spec.status === 'verified') step('verified', 'verified');
  if (spec.status === 'failed') step('post_failed', 'failed');
  if (spec.status === 'skipped') step('skipped', 'skipped', ME);
  if (spec.status === 'stale') step('stale', 'stale');
  const last = steps.length - 1;
  return steps.map(([kind, fromStatus, toStatus, actor], index) => ({
    kind,
    fromStatus,
    toStatus,
    actor,
    at: new Date(detectedAt + Math.round((spec.span * MINUTE * index) / last)).toISOString(),
  }));
}

function toDetail(spec: LeadSpec, index: number, item: Item): LeadDetail {
  const detectedAt = Date.parse(item.firstSeenAt);
  const events = historyOf(spec, detectedAt);
  const at = (kind: LeadEventKind) => events.find((event) => event.kind === kind)?.at ?? null;
  const breakdown = Object.fromEntries(CRITERIA.map((key, i) => [key, spec.scores[i]])) as ScoreBreakdown;
  const score = CRITERIA.reduce((sum, key) => sum + breakdown[key] * SCORE_WEIGHTS[key], 0);
  const state = POST_STATE[spec.status];
  const lead = Lead.parse({
    id: leadId(index),
    version: events.length,
    status: spec.status,
    item: { id: item.id, channel: item.channel, url: item.url, author: item.author, text: item.text, postedAt: item.postedAt },
    sourceIds: [SOURCE[spec.source].id],
    score: Math.round(score * 100) / 100,
    scoreBreakdown: breakdown,
    scoreReason: spec.reason,
    authorRecentlyContacted: false,
    assignee: spec.assignee ?? null,
    claimedAt: at('claimed'),
    draft: spec.draft ? { text: spec.draft, model: 'gomfeed-mau', promptVersion: 'reply-v3', draftedAt: at('drafted'), editedBy: null, editedAt: null, needsReview: false } : null,
    approval: state ? { accountId: ACCOUNT_OF[item.channel], by: spec.assignee ?? ME, at: at('approved') } : null,
    manualPost: null,
    skipKind: spec.status === 'skipped' ? 'not_a_lead' : null,
    post: state
      ? {
          jobId: sampleId('10b', 1000 + index),
          attempt: 1,
          state,
          notBefore: at('approved'),
          commentUrl: state === 'failed' ? null : `${item.url}#tra-loi`,
          error: spec.error ? { code: spec.error[0], message: spec.error[1] } : null,
        }
      : null,
    detectedAt: item.firstSeenAt,
    updatedAt: events.at(-1)?.at,
  });
  return LeadDetail.parse({ lead, events });
}

const item = (n: number, channel: Channel, author: string | null, text: string, seenAt: number, postedAt: number, match: boolean) =>
  Item.parse({
    id: sampleId('17e', n),
    rev: n,
    channel,
    nativeId: `mau-${n.toString()}`,
    url: postUrl(channel, n),
    author,
    text,
    postedAt: new Date(postedAt).toISOString(),
    firstSeenAt: new Date(seenAt).toISOString(),
    lastSeenAt: new Date(seenAt).toISOString(),
    topics: [],
    versionCount: 0,
    industryMatch: match,
  });

/** Posts read in the last day that are nobody's lead, so the Overview counts more posts than leads. */
const OTHER_POSTS = 96;
const OTHER_TEXTS = ['Hôm nay quán đông khách ghê.', 'Có ai biết chỗ mua bàn ghế thanh lý không?', 'Chia sẻ cách sắp lịch nhân viên cuối tuần.', 'Mọi người đang dùng máy in hóa đơn loại nào?'];
const OTHER_CHANNELS: readonly Channel[] = ['facebook', 'facebook', 'threads', 'x', 'facebook', 'instagram', 'reddit', 'threads'];

/** The sample posts and the leads found in them, dated back from `now`. */
export function sampleLeads(now: number): { items: Item[]; leads: Map<string, LeadDetail> } {
  const items: Item[] = [];
  const leads = new Map<string, LeadDetail>();
  for (const [index, spec] of SPECS.entries()) {
    const seenAt = now - spec.seen * MINUTE;
    const post = item(index + 1, SOURCE[spec.source].channel, spec.author, spec.text, seenAt, seenAt - spec.age * MINUTE, spec.status !== 'skipped');
    const detail = toDetail(spec, index, post);
    items.push(post);
    leads.set(detail.lead.id, detail);
  }
  for (let n = 0; n < OTHER_POSTS; n++) {
    // Scattered over the day, the same way on every visit.
    const minutes = 5 + ((n * 137) % (DAY - 10));
    const seenAt = now - minutes * MINUTE;
    items.push(item(1000 + n, OTHER_CHANNELS[n % OTHER_CHANNELS.length]!, null, OTHER_TEXTS[n % OTHER_TEXTS.length]!, seenAt, seenAt - 10 * MINUTE, n % 9 === 0));
  }
  return { items, leads };
}
