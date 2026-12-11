import type { AppLocale } from './config';

/**
 * The few strings the global error page says, copied out of `messages/*.json` so its bundle does
 * not carry every screen's strings in both languages. A test keeps them equal to the originals.
 */
export const GLOBAL_ERROR_MESSAGES = {
  vi: {
    errors: { title: 'Không tải được dữ liệu', load: 'Gomfeed chưa phản hồi. Thử lại sau giây lát; nếu Gomfeed chạy trên máy tính của bạn, kiểm tra máy còn bật.' },
    common: { retry: 'Thử lại' },
  },
  en: {
    errors: { title: 'Could not load the data', load: 'Gomfeed did not answer. Try again in a moment; if Gomfeed runs on your computer, check that it is still on.' },
    common: { retry: 'Try again' },
  },
} satisfies Record<AppLocale, unknown>;
