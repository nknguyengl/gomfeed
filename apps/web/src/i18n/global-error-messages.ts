import type { AppLocale } from './config';

/**
 * The few strings the global error page says, copied out of `messages/*.json` so its bundle does
 * not carry every screen's strings in both languages. A test keeps them equal to the originals.
 */
export const GLOBAL_ERROR_MESSAGES = {
  vi: {
    errors: { title: 'Không tải được dữ liệu', code: 'Mã lỗi: {code}', load: 'Hệ thống chưa trả lời được. Thử lại sau giây lát.' },
    common: { retry: 'Thử lại' },
  },
  en: {
    errors: { title: 'Could not load the data', code: 'Error code: {code}', load: 'Gom Feed could not answer. Try again in a moment.' },
    common: { retry: 'Try again' },
  },
} satisfies Record<AppLocale, unknown>;
