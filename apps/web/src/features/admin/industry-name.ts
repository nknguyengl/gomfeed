/** An industry's name in the reader's language; plain, so server pages can call it too. */
export function industryName(industry: { nameVi: string; nameEn: string }, locale: string): string {
  return locale === 'en' ? industry.nameEn : industry.nameVi;
}
