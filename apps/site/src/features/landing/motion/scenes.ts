import type { LoopApi, Scene } from './loop';

/**
 * The scenes the landing panels play. Each works on the markup the server rendered, through
 * classes, text and attributes only: it never adds or removes a node React owns, and `still`
 * puts every change back.
 */

const all = <T extends Element>(root: Element, selector: string) => [...root.querySelectorAll<T>(selector)];

/**
 * The radar: the newest lead is caught again. Its dot lights near the centre, a spark carries it to
 * the dock, and its card and its line in the feed open at the top while the day's counts go up by one.
 */
function leadRadar(root: HTMLElement): Scene | null {
  const blip = root.querySelector<HTMLElement>('[data-arrive]');
  const item = root.querySelector<HTMLElement>('[data-arrive-card]');
  const card = item?.querySelector<HTMLElement>('.ui-card');
  const spark = root.querySelector<HTMLElement>('[data-spark]');
  if (!blip || !item || !card || !spark) return null;
  const row = root.querySelector<HTMLElement>('[data-arrive-row]');
  const counts = all<HTMLElement>(root, '[data-day], [data-hot]').map((el) => ({ el, text: el.textContent ?? '' }));
  const gone = [blip, item, row];
  const count = (by: number) => counts.forEach(({ el, text }) => (el.textContent = String(Number(text) + by)));
  const ease = (t: number) => 1 - Math.pow(1 - t, 3);
  return {
    still: () => {
      gone.forEach((el) => el?.classList.remove('is-out'));
      blip.classList.remove('is-ping');
      card.classList.remove('is-lit');
      spark.style.cssText = '';
      count(0);
    },
    async cycle(api) {
      await api.wait(2600);
      gone.forEach((el) => el?.classList.add('is-out'));
      count(-1);
      await api.wait(1500);
      blip.classList.remove('is-out');
      blip.classList.add('is-ping');
      await api.wait(620);
      const box = root.getBoundingClientRect();
      const from = blip.getBoundingClientRect();
      const to = item.getBoundingClientRect();
      const x0 = from.left + from.width / 2 - box.left;
      const y0 = from.top + from.height / 2 - box.top;
      const x1 = to.left + 28 - box.left;
      const y1 = to.top + 24 - box.top;
      await api.tween(
        520,
        (k) => {
          spark.style.transform = `translate(${x0 + (x1 - x0) * k}px, ${y0 + (y1 - y0) * k}px) scale(${1 - 0.4 * k})`;
          spark.style.opacity = String(Math.min(1, 4 * k, 5 * (1 - k)));
        },
        ease,
      );
      spark.style.cssText = '';
      item.classList.remove('is-out');
      row?.classList.remove('is-out');
      card.classList.add('is-lit');
      count(0);
      await api.wait(1800);
      card.classList.remove('is-lit');
      blip.classList.remove('is-ping');
      await api.wait(900);
    },
  };
}

/** The industry search: the link is typed again, the suggestions arrive and the pick steps down. */
function industrySearch(root: HTMLElement): Scene | null {
  const q = root.querySelector<HTMLElement>('[data-search-q]');
  const rows = all<HTMLElement>(root, '.ui-search__row');
  if (!q || !rows.length) return null;
  const q0 = q.textContent ?? '';
  const pick = (k: number) => rows.forEach((r, i) => r.classList.toggle('is-sel', i === k));
  return {
    still: () => {
      q.textContent = q0;
      rows.forEach((r) => r.classList.remove('is-wait', 'is-stale'));
      pick(0);
    },
    async cycle(api) {
      rows.forEach((r) => r.classList.add('is-stale'));
      const del = Math.min(14, 260 / Math.max(1, q.textContent?.length ?? 1));
      const per = Math.min(58, 900 / Math.max(1, q0.length));
      for (let i = (q.textContent ?? '').length; i >= 0; i--) {
        q.textContent = q0.slice(0, i);
        await api.wait(del);
      }
      await api.wait(160);
      for (let i = 1; i <= q0.length; i++) {
        q.textContent = q0.slice(0, i);
        await api.wait(Math.round(per * (0.7 + (i % 3) * 0.3)));
        if (i === Math.min(3, q0.length)) {
          pick(-1);
          rows.forEach((r) => {
            r.classList.remove('is-stale');
            r.classList.add('is-wait');
          });
          rows.forEach((r, n) => setTimeout(() => r.classList.remove('is-wait'), 30 + n * 80));
        }
      }
      pick(0);
      await api.wait(520);
      for (let k = 1; k < rows.length; k++) {
        pick(k);
        await api.wait(340);
      }
      await api.wait(400);
    },
  };
}

/** A checklist: the open items tick in turn and the bar fills, then it starts again. */
function checkList(root: HTMLElement): Scene | null {
  const items = all<HTMLElement>(root, '.ui-check');
  if (!items.length) return null;
  const bar = root.querySelector<HTMLElement>('[data-checks-bar]');
  const count = root.querySelector<HTMLElement>('[data-checks-count]');
  const start = items.filter((i) => i.classList.contains('is-done')).length;
  const count0 = count?.textContent ?? '';
  const show = (n: number) => {
    items.forEach((it, i) => it.classList.toggle('is-done', i < n));
    bar?.style.setProperty('--k', String(n / items.length));
    if (count) count.textContent = count0.replace(/\d+/, String(n));
  };
  const step = Math.max(320, Math.min(900, 2000 / Math.max(1, items.length - start)));
  return {
    still: () => {
      root.classList.remove('is-reset');
      items.forEach((i) => i.classList.remove('is-now'));
      show(start);
    },
    async cycle(api) {
      root.classList.add('is-reset');
      show(start);
      await api.wait(300);
      root.classList.remove('is-reset');
      for (let n = start + 1; n <= items.length; n++) {
        items[n - 1]!.classList.add('is-now');
        show(n);
        await api.wait(step);
        items[n - 1]!.classList.remove('is-now');
      }
      await api.wait(390);
    },
  };
}

/**
 * A notification stack: the oldest leaves at the bottom and comes round to the top, the others
 * slide down (reordered with CSS `order`, never moved in the DOM). The times stay with their
 * places, and once the stack has moved only the top one could keep its button, so none does.
 */
function notifyStack(root: HTMLElement): Scene | null {
  const items = all<HTMLElement>(root, '.ui-note');
  if (items.length < 2) return null;
  const times = items.map((li) => li.querySelector('time')?.textContent ?? null);
  let order = items.map((_, i) => i);
  const place = () =>
    order.forEach((item, pos) => {
      const li = items[item]!;
      li.style.order = String(pos);
      const t = li.querySelector('time');
      if (t && times[pos] != null) t.textContent = times[pos];
    });
  return {
    still: () => {
      order = items.map((_, i) => i);
      items.forEach((li) => {
        li.classList.remove('is-leave', 'is-wait', 'is-bare');
        li.style.order = '';
        li.style.transform = '';
        li.style.transition = '';
      });
      place();
      items.forEach((li) => (li.style.order = ''));
    },
    async cycle(api) {
      for (let step = 0; step < 3; step++) {
        const before = items.map((li) => li.getBoundingClientRect().top);
        const old = items[order[order.length - 1]!]!;
        old.classList.add('is-leave');
        await api.wait(260);
        order = [order[order.length - 1]!, ...order.slice(0, -1)];
        old.style.transition = 'none';
        old.classList.remove('is-leave');
        old.classList.add('is-wait');
        place();
        items.forEach((li, i) => {
          li.classList.add('is-bare');
          if (li === old) return;
          const dy = before[i]! - li.getBoundingClientRect().top;
          li.style.transition = 'none';
          li.style.transform = `translateY(${dy}px)`;
        });
        old.getBoundingClientRect();
        items.forEach((li) => {
          li.style.transition = '';
          li.style.transform = '';
        });
        old.classList.remove('is-wait');
        await api.wait(step < 2 ? 820 : 400);
      }
    },
  };
}

/** The posting pace: one switch flips at a time, coming back to the page's own state. */
function pacingToggles(root: HTMLElement): Scene | null {
  const rows = all<HTMLElement>(root, '.ui-tg');
  const sw = rows.map((r) => r.querySelector<HTMLElement>('.ui-switch'));
  if (!rows.length || sw.some((s) => !s)) return null;
  const switches = sw as HTMLElement[];
  const count = root.querySelector<HTMLElement>('[data-tg-count]');
  const count0 = count?.textContent ?? '';
  const initial = switches.map((s) => s.classList.contains('is-on'));
  const n = rows.length;
  const a = Math.min(2, n - 1);
  const c = Math.min(3, n - 1);
  const order = [a, 0, a, c, 0, c];
  const set = (i: number, on: boolean) => {
    switches[i]!.classList.toggle('is-on', on);
    switches[i]!.setAttribute('aria-checked', String(on));
  };
  const tally = () => {
    if (count) count.textContent = count0.replace(/\d+/, String(switches.filter((s) => s.classList.contains('is-on')).length));
  };
  let k = 0;
  return {
    still: () => {
      k = 0;
      rows.forEach((r) => r.classList.remove('is-active'));
      initial.forEach((on, i) => set(i, on));
      tally();
    },
    async cycle(api) {
      await api.wait(240);
      for (let m = 0; m < 2; m++) {
        const i = order[k++ % order.length]!;
        rows[i]!.classList.add('is-active');
        set(i, !switches[i]!.classList.contains('is-on'));
        tally();
        await api.wait(900);
        rows[i]!.classList.remove('is-active');
        await api.wait(m < 1 ? 200 : 380);
      }
    },
  };
}

/** The match count: the bars sink to the fortnight before and rise to this one. */
function matchStat(root: HTMLElement): Scene | null {
  const svg = root.querySelector<SVGSVGElement>('svg[data-stat-chart]');
  const rects = svg ? all<SVGRectElement>(svg, 'rect') : [];
  const grid = svg?.querySelector('[data-stat-grid]');
  const values = (root.dataset.values ?? '').split(',').map(Number);
  const prev = (root.dataset.prev ?? '').split(',').map(Number);
  if (!svg || !rects.length || rects.length !== values.length || prev.length !== values.length) return null;
  const max = Math.max(...values, ...prev) * 1.08;
  let last = 1;
  // drawn in the svg's own CSS pixels, so the bars keep round corners at any height
  const draw = (k: number) => {
    last = k;
    const w = Math.round(svg.clientWidth) || 400;
    const h = Math.round(svg.clientHeight) || 120;
    const n = values.length;
    const gap = Math.max(4, Math.min(8, (w / n) * 0.28));
    const bw = (w - gap * (n - 1)) / n;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    grid?.setAttribute('d', [0.25, 0.5, 0.75].map((f) => `M0 ${Math.round(h * f) + 0.5}H${w}`).join(''));
    values.forEach((v, i) => {
      const val = prev[i]! + (v - prev[i]!) * k;
      const bh = Math.max(4, (val / max) * (h - 8));
      const r = rects[i]!;
      r.setAttribute('x', (i * (bw + gap)).toFixed(2));
      r.setAttribute('y', (h - bh).toFixed(2));
      r.setAttribute('width', bw.toFixed(2));
      r.setAttribute('height', bh.toFixed(2));
    });
  };
  const resize = new ResizeObserver(() => draw(last));
  resize.observe(svg);
  const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  return {
    still: () => draw(1),
    async cycle(api: LoopApi) {
      await api.tween(600, (k) => draw(1 - k), ease);
      await api.wait(150);
      await api.tween(1700, draw, ease);
      await api.wait(430);
    },
    destroy: () => resize.disconnect(),
  };
}

export const SCENES = {
  radar: leadRadar,
  search: industrySearch,
  checklist: checkList,
  notify: notifyStack,
  toggles: pacingToggles,
  stat: matchStat,
} satisfies Record<string, (root: HTMLElement) => Scene | null>;

export type SceneName = keyof typeof SCENES;
