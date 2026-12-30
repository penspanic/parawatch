/**
 * Issue and pull request numbers in a card's text (`#12`, `ways#28`, `owner/repo#12`) as links.
 * A bare `#12` belongs to the card's repository; a repository named without its owner must be one
 * parawatch knows; anything it cannot place stays text rather than linking to a guess.
 */

export interface RefContext {
  /** `host/owner/repo` of the card */
  repo?: string;
  /** every `host/owner/repo` known here */
  repos?: string[];
  /** pull requests and issues parawatch has read, for their own URL and title */
  known?: { key: string; url: string; title?: string }[];
}

export interface RefLink {
  text: string;
  url: string;
  title?: string;
}

/** `#12`, `repo#12` or `owner/repo#12`, not inside a word, a path, a URL fragment or an HTML entity. */
const REF = /(?<![\w/#&.-])(?:(?:([\w.-]+)\/)?([\w.-]+))?#(\d+)(?![\w-])/g;
/** Spans whose `#12` is not a reference: inline code, Markdown links and images, autolinks and URLs. */
const KEEP = /`[^`\n]*`|!?\[[^\]\n]*\]\([^)\n]*\)|<[^>\n]+>|https?:\/\/[^\s<>)]+/g;
const FENCE = /^ {0,3}(```|~~~)/;

/** Where `owner/repo#n` or `repo#n` or `#n` points, or undefined when it cannot be placed. */
export function resolveRef(ctx: RefContext, owner: string | undefined, name: string | undefined, num: string): RefLink | undefined {
  const repos = ctx.repos ?? [];
  let full: string | undefined;
  if (!name) full = ctx.repo;
  else if (owner) {
    const want = `${owner}/${name}`.toLowerCase();
    full = repos.find((r) => r.endsWith(`/${want}`) && r.split("/").length === 3) ?? `${ctx.repo?.split("/")[0] ?? "github.com"}/${want}`;
  } else {
    const want = name.toLowerCase();
    const named = (r: string) => r.split("/")[2] === want;
    if (ctx.repo && named(ctx.repo)) full = ctx.repo;
    else {
      const hits = repos.filter(named);
      if (hits.length === 1) full = hits[0];
    }
  }
  if (!full) return undefined;
  const text = `${owner ? `${owner}/` : ""}${name ?? ""}#${num}`;
  const key = `${full}#${num}`;
  const hit = ctx.known?.find((k) => k.key.toLowerCase() === key);
  if (hit) return { text, url: hit.url, title: hit.title };
  const [host, ...rest] = full.split("/");
  return { text, url: `https://${host}/${rest.join("/")}/issues/${num}` };
}

/** Plain text (a title, a comment) cut into text and links. */
export function refPieces(text: string, ctx: RefContext): (string | RefLink)[] {
  const out: (string | RefLink)[] = [];
  const push = (s: string) => {
    if (!s) return;
    if (typeof out[out.length - 1] === "string") out[out.length - 1] += s;
    else out.push(s);
  };
  for (const [start, end, keep] of spans(text)) {
    if (keep) {
      push(text.slice(start, end));
      continue;
    }
    const part = text.slice(start, end);
    REF.lastIndex = 0;
    let m: RegExpExecArray | null;
    let from = 0;
    while ((m = REF.exec(part))) {
      const link = resolveRef(ctx, m[1], m[2], m[3]!);
      if (!link) continue;
      push(part.slice(from, m.index));
      out.push(link);
      from = m.index + m[0].length;
    }
    push(part.slice(from));
  }
  return out;
}

/** Markdown with its references turned into Markdown links; code blocks, code spans and links are left alone. */
export function linkRefs(md: string, ctx: RefContext): string {
  if (!md.includes("#")) return md;
  let fenced: string | undefined;
  return md
    .split("\n")
    .map((line) => {
      const f = FENCE.exec(line)?.[1];
      if (fenced) {
        if (f === fenced) fenced = undefined;
        return line;
      }
      if (f) {
        fenced = f;
        return line;
      }
      return refPieces(line, ctx)
        .map((p) => (typeof p === "string" ? p : `[${p.text}](${p.url}${p.title ? ` "${p.title.replace(/["\\]/g, "\\$&")}"` : ""})`))
        .join("");
    })
    .join("\n");
}

/** The text cut into [start, end, keep] spans, `keep` marking what must not be read for references. */
function spans(text: string): [number, number, boolean][] {
  const out: [number, number, boolean][] = [];
  let at = 0;
  KEEP.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = KEEP.exec(text))) {
    if (m.index > at) out.push([at, m.index, false]);
    out.push([m.index, m.index + m[0].length, true]);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push([at, text.length, false]);
  return out;
}

/**
 * Markdown from a session's chat, where links may lead to places only its own app knows (a file by
 * its path in the project, another session, a terminal tab): those become plain words. Web pages
 * and files by their whole path stay links, without the line number the app takes after a path.
 */
export function plainLinks(md: string): string {
  return md.replace(/(!?)\[((?:[^\[\]]|\[[^\]]*\])*)\]\((<[^>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"]*")?\)/g, (all, _pic: string, words: string, to: string) => {
    const url = to.replace(/^<|>$/g, "");
    if (/^https?:\/\//i.test(url)) return all;
    if (/^(\/|[A-Za-z]:[\\/])/.test(url)) return `[${words}](<${unescaped(url).replace(/:\d+(?:-\d+)?$/, "")}>)`;
    return words;
  });
}

function unescaped(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}
