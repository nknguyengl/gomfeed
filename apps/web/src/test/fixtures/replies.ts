import { ReplyPage } from '@gomfeed/contracts';

import { LEADS } from './leads';
import { TEAMMATE_NAME } from './members';
import { ago, fixtureId, ID_PREFIX } from './workspace';

// Replies are read on Facebook and Threads only; the posted lead is on Threads.
const posted = LEADS.find((lead) => lead.post?.state === 'posted' && lead.item.channel === 'threads');
if (!posted?.draft || !posted.post?.commentUrl) throw new Error('the leads fixture has a comment posted on Threads');
const commentUrl = posted.post.commentUrl;

const under = {
  leadId: posted.id,
  platform: 'threads',
  comment: { text: posted.draft.text, url: commentUrl, postedAt: ago(40) },
  post: { url: posted.item.url, author: posted.item.author },
};

/**
 * Replies newest first: three nobody has seen yet (one whose author link is not a web address), one
 * a member marked seen, and one marked by a member who has since left.
 */
export const REPLIES: ReplyPage['replies'] = ReplyPage.parse({
  nextCursor: null,
  replies: [
    {
      id: fixtureId(ID_PREFIX.reply, 1),
      ...under,
      author: 'Võ Thị An',
      authorUrl: 'https://www.facebook.com/an.vo.demo',
      text: 'Bạn gửi mình báo giá gói website cơ bản nhé, shop mình mới mở.',
      url: `${commentUrl}&reply_comment_id=1`,
      publishedAt: ago(12),
      firstSeenAt: ago(9),
      seenAt: null,
      seenByName: null,
    },
    {
      id: fixtureId(ID_PREFIX.reply, 2),
      ...under,
      author: 'mai.demo',
      authorUrl: 'javascript:alert(1)',
      text: 'Thanks! Could you share two Framer sites you shipped this year?',
      url: null,
      publishedAt: null,
      firstSeenAt: ago(22),
      seenAt: null,
      seenByName: null,
    },
    {
      id: fixtureId(ID_PREFIX.reply, 3),
      ...under,
      author: 'Trần Minh',
      authorUrl: null,
      text: 'Bên bạn có làm thêm app đặt hàng không?',
      url: `${commentUrl}&reply_comment_id=3`,
      publishedAt: ago(30),
      firstSeenAt: ago(28),
      seenAt: null,
      seenByName: null,
    },
    {
      id: fixtureId(ID_PREFIX.reply, 4),
      ...under,
      author: 'founder.demo',
      authorUrl: 'https://www.threads.net/@founder.demo',
      text: 'Following, we need the same next quarter.',
      url: `${commentUrl}&reply_comment_id=4`,
      publishedAt: ago(70),
      firstSeenAt: ago(66),
      seenAt: ago(50),
      seenByName: TEAMMATE_NAME,
    },
    {
      id: fixtureId(ID_PREFIX.reply, 5),
      ...under,
      author: 'Hoàng Nam',
      authorUrl: null,
      text: 'Mình cũng quan tâm.',
      url: null,
      publishedAt: ago(38),
      firstSeenAt: ago(36),
      seenAt: ago(20),
      seenByName: null,
    },
  ],
}).replies;
