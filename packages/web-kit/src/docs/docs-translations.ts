import { uiTranslations } from 'fumadocs-ui/i18n';

import type { DocsI18n } from './docs-i18n.ts';

/**
 * The words of the guides' own controls (search, contents, page links). Fumadocs ships English; the
 * Vietnamese is written here, since no language pack covers it.
 */
export const docsTranslations = (i18n: DocsI18n) =>
  i18n
    .translations()
    .extend(uiTranslations())
    .add({
      en: { displayName: 'English' },
      vi: {
        displayName: 'Tiếng Việt',
        'Search(search trigger)': 'Tìm trong hướng dẫn',
        'Open Search(search trigger)(aria-label)': 'Mở tìm kiếm',
        'Search(search dialog)': 'Tìm trong hướng dẫn',
        'Close Search(search dialog)(aria-label)': 'Đóng tìm kiếm',
        'No results found(search dialog)': 'Không tìm thấy kết quả',
        'Search failed(search dialog)': 'Không tìm được, thử lại sau',
        'Search failed, showing results for {query}(search dialog)': 'Không tìm được, đang hiện kết quả cho {query}',
        'On this page(table of contents)': 'Trên trang này',
        'No Headings(table of contents)': 'Trang này không có mục nào',
        'Table of Contents(inline table of contents)': 'Mục lục',
        'Next Page(pagination)': 'Trang sau',
        'Previous Page(pagination)': 'Trang trước',
        'Last updated on(page footer)': 'Cập nhật lần cuối',
        'Choose a language(language switcher)': 'Chọn ngôn ngữ',
        'Language(language switcher)': 'Ngôn ngữ',
        'Toggle Theme(theme switcher)(aria-label)': 'Đổi giao diện sáng tối',
        'Light(theme switcher)(aria-label)': 'Sáng',
        'Dark(theme switcher)(aria-label)': 'Tối',
        'System(theme switcher)(aria-label)': 'Theo hệ thống',
        'Theme(site menu)': 'Giao diện',
        'Open Sidebar(aria-label)': 'Mở thanh bên',
        'Close Sidebar(aria-label)': 'Đóng thanh bên',
        'Open Sidebar(sidebar)(aria-label)': 'Mở thanh bên',
        'Close Sidebar(sidebar)(aria-label)': 'Đóng thanh bên',
        'Collapse Sidebar(sidebar)(aria-label)': 'Thu gọn thanh bên',
        'Hide Sidebar(sidebar)': 'Ẩn thanh bên',
        'Show Sidebar(sidebar)': 'Hiện thanh bên',
        'Skip to Content(skip link)': 'Tới nội dung',
        'Copy Anchor Link(heading anchor)(aria-label)': 'Chép liên kết tới mục này',
        'Copied Anchor Link(heading anchor)(aria-label)': 'Đã chép liên kết',
        'Copy Text(code block)(aria-label)': 'Chép đoạn này',
        'Copied Text(code block)(aria-label)': 'Đã chép',
        'Copy Link(accordion)(aria-label)': 'Chép liên kết',
        'Copied Link(accordion)(aria-label)': 'Đã chép liên kết',
        'Page Not Found(404 not found page)': 'Không tìm thấy trang',
        'The page you are looking for might have been removed, had its name changed, or is temporarily unavailable.(404 not found page)':
          'Trang bạn tìm có thể đã bị xoá, đổi tên hoặc tạm thời không mở được.',
        'Back to Home(404 not found page)': 'Về trang chủ',
        'Toggle Menu(home layout header)(aria-label)': 'Mở menu',
        'Image Viewer(image zoom)(aria-label)': 'Xem ảnh',
        'Close(image zoom)(aria-label)': 'Đóng',
        'Next Image(image zoom)(aria-label)': 'Ảnh sau',
        'Previous Image(image zoom)(aria-label)': 'Ảnh trước',
        'Options(aria-label)': 'Tuỳ chọn',
      },
    });
