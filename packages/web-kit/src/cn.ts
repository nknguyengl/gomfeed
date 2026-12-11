import { createCn } from 'cn/config';

/**
 * Class merging that knows the design system's own font sizes (theme.css `@theme`). The stock
 * merger reads `text-body` or `text-h2` as a text color, so a later `text-foreground` dropped the
 * size and a later `text-body` dropped the color (white labels on large buttons turned dark).
 */
export const cn = createCn({
  extend: { classGroups: { 'font-size': [{ text: ['body', 'h1', 'h2', 'display'] }], shadow: [{ shadow: ['subtle', 'rail', 'card'] }] } },
});
