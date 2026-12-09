/**
 * The made-up shop the landing page shows: a water-filter seller in Thu Duc and the people asking
 * to buy. Names stay as they are in both languages; every sentence lives in the `landing` messages.
 */

export const NETWORKS = ['facebook', 'tiktok', 'threads', 'youtube'] as const;
export type Network = (typeof NETWORKS)[number];
export const NETWORK_NAMES: Record<Network, string> = {
  facebook: 'Facebook',
  tiktok: 'TikTok',
  threads: 'Threads',
  youtube: 'YouTube',
};

/** The three leads the hero's flow hands out. */
export const HERO_LEADS = [
  { key: 'ha', initials: 'TH', name: 'Trần Thu Hà', score: 92 },
  { key: 'quan', initials: 'MQ', name: 'Lê Minh Quân', score: 84 },
  { key: 'anh', initials: 'NA', name: 'Phạm Ngọc Anh', score: 71 },
] as const;

/** The radar's slices, one per network, in degrees clockwise from the top. */
export const RADAR_SECTORS = [
  { network: 'facebook', from: 0, to: 186 },
  { network: 'tiktok', from: 186, to: 262 },
  { network: 'threads', from: 262, to: 314 },
  { network: 'youtube', from: 314, to: 360 },
] as const satisfies readonly { network: Network; from: number; to: number }[];

/** The radar's rings, in minutes of age; the last one is the rim. */
export const RADAR_RINGS = [
  { key: 'hour', minutes: 60 },
  { key: 'six', minutes: 360 },
  { key: 'day', minutes: 1440 },
] as const;

/** The rim's radius, in percent of the radar's box, as the app draws it. */
export const RADAR_RIM = 46.8;

/** How far from the centre a lead of this age sits, as a share of the rim: the centre is now, the rim a day ago. */
export const radarRadius = (minutes: number) => 0.2 + 0.8 * Math.sqrt(Math.min(1, minutes / 1440));

/** A place on the radar, in percent of its box, from an angle in degrees and an age in minutes. */
export function radarPoint(angle: number, minutes: number): { x: number; y: number } {
  const r = radarRadius(minutes) * RADAR_RIM;
  const rad = (angle * Math.PI) / 180;
  return { x: 50 + r * Math.sin(rad), y: 50 - r * Math.cos(rad) };
}

export type RadarTag = 'hot' | 'good' | 'watch';
/** How well a lead fits, as the app words it. */
export const radarTag = (score: number): RadarTag => (score >= 75 ? 'hot' : score >= 60 ? 'good' : 'watch');

/**
 * The shop's leads of the day, newest first: where each sits across its network's slice (0 to 1),
 * its age in minutes, its score, and whether somebody already took it.
 */
export const RADAR_LEADS = [
  { key: 'ha', name: 'Trần Thu Hà', network: 'facebook', at: 0.36, age: 2, score: 92, taken: false },
  { key: 'quan', name: 'Lê Minh Quân', network: 'facebook', at: 0.62, age: 18, score: 84, taken: false },
  { key: 'anh', name: 'Phạm Ngọc Anh', network: 'threads', at: 0.4, age: 41, score: 71, taken: false },
  { key: 'khang', name: 'Vũ Đức Khang', network: 'facebook', at: 0.2, age: 75, score: 88, taken: false },
  { key: 'yen', name: 'Đỗ Hải Yến', network: 'tiktok', at: 0.5, age: 130, score: 66, taken: false },
  { key: 'tam', name: 'Bùi Thanh Tâm', network: 'youtube', at: 0.5, age: 200, score: 63, taken: false },
  { key: 'linh', name: 'Hoàng Gia Linh', network: 'facebook', at: 0.8, age: 320, score: 90, taken: true },
  { key: 'dung', name: 'Ngô Tiến Dũng', network: 'threads', at: 0.7, age: 450, score: 58, taken: false },
  { key: 'ngan', name: 'Đặng Kim Ngân', network: 'facebook', at: 0.45, age: 640, score: 86, taken: true },
  { key: 'sang', name: 'Lý Phước Sang', network: 'tiktok', at: 0.3, age: 900, score: 55, taken: false },
  { key: 'trang', name: 'Mai Thảo Trang', network: 'facebook', at: 0.25, age: 1250, score: 52, taken: false },
] as const satisfies readonly {
  key: string;
  name: string;
  network: Network;
  at: number;
  age: number;
  score: number;
  taken: boolean;
}[];

/** The angle a lead sits at, in degrees clockwise from the top. */
export function radarAngle(lead: { network: Network; at: number }): number {
  const sector = RADAR_SECTORS.find((s) => s.network === lead.network)!;
  return sector.from + (sector.to - sector.from) * lead.at;
}

/** The newest leads, which the dock beside the radar holds as cards. */
export const DOCK_LEADS = [
  { key: 'ha', phone: false, source: true },
  { key: 'quan', phone: true, source: true },
  { key: 'anh', phone: false, source: false },
  { key: 'khang', phone: false, source: true },
] as const;

/** What the radar just did, newest first: a lead it caught or a source it read. */
export const RADAR_FEED = [
  { kind: 'lead', key: 'ha', time: '9:41' },
  { kind: 'run', key: 'thuDuc', network: 'facebook', time: '9:41' },
  { kind: 'run', key: 'tiktok', network: 'tiktok', time: '9:40' },
  { kind: 'lead', key: 'quan', time: '9:25' },
  { kind: 'run', key: 'quan9', network: 'facebook', time: '9:24' },
  { kind: 'lead', key: 'anh', time: '9:02' },
] as const;

/** The sources the radar listens to, with the leads each caught today. */
export const RADAR_SOURCES = [
  { key: 'thuDuc', network: 'facebook' },
  { key: 'quan9', network: 'facebook' },
  { key: 'tiktok', network: 'tiktok' },
] as const;

/** The counts beside the day's number. */
export const RADAR_TILES = [
  { key: 'waiting', value: 6 },
  { key: 'posted', value: 2 },
  { key: 'items', value: 1284 },
] as const;

/** The posts the radar read without finding a buyer: faint specks, the same on every render. */
export const RADAR_DUST = (() => {
  let seed = 7;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return Array.from({ length: 46 }, (_, i) => ({ key: i, ...radarPoint(next() * 360, 20 + next() * next() * 1400) }));
})();

/** Matches of 80% or more per day over the last fortnight, and over the fortnight before. */
export const STAT_VALUES = [6, 9, 7, 11, 8, 12, 10, 9, 13, 11, 12, 10, 13, 14];
export const STAT_PREV = [5, 6, 6, 8, 7, 9, 8, 8, 9, 9, 10, 9, 10, 9];

/** The hub diagram: where each network sits around Gom Feed, in percent of the panel. */
export const HUB_SPOKES: { network: Network; x: number; y: number }[] = [
  { network: 'facebook', x: 78, y: 28 },
  { network: 'tiktok', x: 78, y: 72 },
  { network: 'threads', x: 22, y: 72 },
  { network: 'youtube', x: 22, y: 28 },
];

/** The lines drawn behind the footer, all meeting at the right edge. */
/**
 * The footer's lines: where each starts on the left edge, as a share of the footer's height, and
 * how its light runs. They all end at the footer's call to action.
 */
export const FOOTER_LINES = [-0.1, 0.07, 0.22, 0.36, 0.5, 0.64, 0.78, 0.93, 1.1].map((start, i) => ({
  start,
  duration: [5, 6.3, 7.6][i % 3]!,
  delay: [0, 1.7, 3.4, 5.1, 0.8, 2.5, 4.2, 5.9, 1.6][i]!,
}));
