// The commands package entry: importing it registers every command; the host reads `commands`.
import './group-feed.js';
import './home-feed-facebook.js';
import './home-feed-reddit.js';
import './home-feed-threads.js';
import './explore-feed-instagram.js';
import './facebook-comment.js';
import './facebook-comment-replies.js';
import './threads-reply.js';
import './threads-comment-replies.js';
import './instagram-comment.js';
import './twitter-timeline.js';
import './twitter-profile.js';
import './twitter-thread.js';
import './twitter-reply.js';
import './reddit-whoami.js';
import './reddit-read.js';
import './reddit-user-comments.js';
import './reddit-comment.js';
import './tiktok-search-comments.js';
import { registeredCommands } from './registry.js';

export const commands = registeredCommands();
