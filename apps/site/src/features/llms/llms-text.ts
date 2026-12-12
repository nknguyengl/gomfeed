/** A page llms.txt links to: its title, full address and summary. */
export type LlmsLink = { title: string; url: string; description?: string };
export type LlmsSection = { title: string; links: LlmsLink[] };

/**
 * The site as llms.txt (https://llmstxt.org) writes it: the name as the H1, the summary as a
 * quote, then one Markdown list of links per section.
 */
export function llmsText(name: string, summary: string, sections: LlmsSection[]): string {
  const line = (link: LlmsLink) => `- [${link.title}](${link.url})${link.description ? `: ${link.description}` : ''}`;
  const blocks = sections
    .filter((section) => section.links.length > 0)
    .map((section) => [`## ${section.title}`, '', ...section.links.map(line)].join('\n'));
  return [`# ${name}`, `> ${summary}`, ...blocks].join('\n\n') + '\n';
}
