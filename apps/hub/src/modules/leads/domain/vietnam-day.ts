const VIETNAM_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The calendar day of `at` in Vietnam (YYYY-MM-DD), and the instant it began (Vietnam keeps UTC+7 all year). */
export function vietnamDay(at: Date): { day: string; start: Date } {
  const day = VIETNAM_DAY.format(at);
  return { day, start: new Date(`${day}T00:00:00+07:00`) };
}
