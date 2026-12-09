/**
 * Lead prompt templates: Markdown with `{{name}}` placeholders, a system part and a user part
 * split by a `<!-- user -->` line. The post and its author go between `<post>` and `</post>`; the
 * template tells the model that this block is data, and any such tag inside the post or the
 * author is removed so neither can close the block early. The workspace's industry profile goes
 * between `<industry_profile>` and `</industry_profile>` the same way: it comes from the catalog,
 * which a model may have written, so it is data and its own tags are removed too.
 */

export const PLACEHOLDERS = ['services', 'tone', 'notes', 'area', 'post', 'author', 'channel', 'industry', 'leadDefinition', 'scoreCriteria', 'language', 'notLeads'] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];
export type PromptValues = Record<Placeholder, string>;

/** Placeholders filled from the industry profile: a template using one needs an industry. */
export const INDUSTRY_PLACEHOLDERS: readonly Placeholder[] = ['industry', 'leadDefinition', 'scoreCriteria'];

/** Longest post text put in a prompt; the start of a post says what it asks for. */
export const POST_MAX_CHARS = 4000;

const USER_MARKER = /^\s*<!--\s*user\s*-->\s*$/m;
const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;
const POST_TAG = /<\s*\/?\s*post\s*>/gi;
const PROFILE_TAG = /<\s*\/?\s*industry_profile\s*>/gi;
const NOT_LEADS_TAG = /<\s*\/?\s*(not_leads|example)\s*>/gi;

/**
 * `text` with every match of `tag` removed, again until none is left: one pass over
 * `<</post>/post>` would leave a `</post>` that closes the fence.
 */
export function withoutTags(text: string, ...tags: readonly RegExp[]): string {
  let out = text;
  for (let before = ''; before !== out; ) {
    before = out;
    for (const tag of tags) out = out.replace(tag, ' ');
  }
  return out;
}

/** Most posts the owner marked "not a lead" shown to the detect prompt, newest first. */
export const NOT_LEAD_EXAMPLES = 5;
/** Longest text of one such post in the prompt; the start says what kind of post it is. */
export const NOT_LEAD_EXAMPLE_CHARS = 300;
const NOT_LEAD_REASON_CHARS = 200;

/** A post the owner marked "not a lead", and why when they said. */
export interface NotLeadExample {
  text: string;
  reason: string | null;
}

export interface PromptTemplate {
  /** `llm_calls.prompt_version`: the file name, e.g. `detect@v1`. */
  version: string;
  system: string;
  user: string;
  /** The placeholders the template uses. */
  uses: ReadonlySet<Placeholder>;
}

/** Splits and checks a template; an unknown placeholder or a missing user part is a bug in the file. */
export function parseTemplate(version: string, source: string): PromptTemplate {
  const parts = source.split(USER_MARKER);
  if (parts.length !== 2) throw new Error(`${version}: the template needs exactly one "<!-- user -->" line`);
  const uses = new Set<Placeholder>();
  for (const match of source.matchAll(PLACEHOLDER)) {
    const name = match[1] ?? '';
    if (!(PLACEHOLDERS as readonly string[]).includes(name)) throw new Error(`${version}: unknown placeholder {{${name}}}`);
    uses.add(name as Placeholder);
  }
  const [system = '', user = ''] = parts;
  return { version, system: system.trim(), user: user.trim(), uses };
}

/**
 * The post as it may appear inside the `<post>` block: no delimiter tags, cut to `POST_MAX_CHARS`.
 * Well-formed before and after the cut: a lone surrogate (or half an emoji at the cut) is an
 * invalid JSON string to the providers, which answer 400.
 */
export function postBlockText(text: string): string {
  return withoutTags(text.toWellFormed(), POST_TAG).trim().slice(0, POST_MAX_CHARS).toWellFormed();
}

/** Text that goes inside the `<not_leads>` block: one line, none of the fences' tags, cut to `max`. */
function exampleText(text: string, max: number): string {
  const clean = withoutTags(text.toWellFormed(), NOT_LEADS_TAG, POST_TAG, PROFILE_TAG).replace(/\s+/g, ' ').trim();
  return clean.slice(0, max).toWellFormed();
}

/**
 * The `{{notLeads}}` value: each example an `<example>` block with its text and, when given, the
 * owner's reason. The texts and reasons come from posts and members, so they lose every tag that
 * could close a fence early.
 */
export function notLeadsBlock(examples: readonly NotLeadExample[]): string {
  const blocks = examples
    .map((e) => ({ text: exampleText(e.text, NOT_LEAD_EXAMPLE_CHARS), reason: e.reason ? exampleText(e.reason, NOT_LEAD_REASON_CHARS) : '' }))
    .filter((e) => e.text !== '')
    .map((e) => `<example>\n${e.text}${e.reason ? `\nWhy not: ${e.reason}` : ''}\n</example>`);
  return blocks.length > 0 ? blocks.join('\n') : '(none yet)';
}

function fill(part: string, values: PromptValues): string {
  return part.replace(PLACEHOLDER, (_, name: string) => values[name as Placeholder].toWellFormed());
}

/** The system and user messages of `template` for one post. */
export function renderPrompt(template: PromptTemplate, values: PromptValues): { system: string; user: string } {
  // The author is one line: a name with line breaks cannot pass for more of the prompt.
  const author = postBlockText(values.author).replace(/\s+/g, ' ').slice(0, 200).toWellFormed();
  // Profile values keep their line breaks (`scoreCriteria` is a list) but lose the fence's tags.
  const profile = (value: string) => withoutTags(value.toWellFormed(), PROFILE_TAG, POST_TAG);
  const safe: PromptValues = {
    ...values,
    post: postBlockText(values.post),
    author,
    services: profile(values.services),
    notes: profile(values.notes),
    industry: profile(values.industry),
    leadDefinition: profile(values.leadDefinition),
    scoreCriteria: profile(values.scoreCriteria),
  };
  return { system: fill(template.system, safe), user: fill(template.user, safe) };
}
