/**
 * How a card's attachments are shown: a caption on each, which choice a picture belongs to, which
 * pictures are one comparison (before and after, on and off, A and B), and a grid. Everything
 * points at attachments by their place in `attach`, not by path, because a path is mapped to each
 * machine's own folders while its place stays the same. A copy that does not know `media` shows the
 * attachments as before.
 */
import fs from "node:fs";
import path from "node:path";
import { UserError } from "./errors.js";
import { beforeAfter, isBeforeAfter, saysJoined } from "./lang.js";
import type { CardMedia } from "./types.js";

export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i;
export const SOUND_FILE = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i;
export const VIDEO_FILE = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const MAX_GRID = 6;
const MAX_CAPTION = 80;

export interface AttachSpec {
  file: string;
  caption?: string;
}

/** A path as a person or an agent writes one: absolute on either system, home-relative, relative or a URL. */
function looksLikePath(s: string): boolean {
  return (
    /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ||
    path.posix.isAbsolute(s) ||
    path.win32.isAbsolute(s) ||
    /^~[\\/]/.test(s) ||
    /^\.\.?[\\/]/.test(s) ||
    fs.existsSync(s)
  );
}

/**
 * One `--attach` value: a file, or `caption=file`. A value that is itself a file that exists is a
 * file even when it holds a `=`, and the split is at the first `=` whose right side is a path.
 */
export function parseAttach(spec: string): AttachSpec {
  const { name, file } = namedFile(spec);
  return name ? { file, caption: name.slice(0, MAX_CAPTION) } : { file };
}

function namedFile(spec: string): { name?: string; file: string } {
  const s = spec.trim();
  if (!s.includes("=") || fs.existsSync(s)) return { file: s };
  let at = s.indexOf("=");
  while (at > 0) {
    const name = s.slice(0, at).trim();
    const file = s.slice(at + 1).trim();
    if (name && file && looksLikePath(file)) return { name, file };
    at = s.indexOf("=", at + 1);
  }
  return { file: s };
}

/** What an agent gives of a card's pictures: files, and what each is. */
export interface MediaInput extends MediaFlags {
  attach?: string[];
  /** choices, each optionally `choice=file` */
  options?: string[];
  /** `--before` and `--after`: files, each optionally `caption=file`, in pairs */
  before?: string[];
  after?: string[];
}

const isShown = (f: string) => IMAGE_FILE.test(f) || VIDEO_FILE.test(f) || SOUND_FILE.test(f);
/** so that what stands after a `=` is read as a path */
const full = (f: string) => (looksLikePath(f) ? f : path.resolve(f));
const given = (xs: string[] | undefined) => (xs ?? []).filter((x) => x.trim());

/**
 * Takes the files out of `--before`, `--after` and the choices, and says with the attachments what
 * they gave: which files are one comparison, and which choice a picture belongs to. What is said
 * where a file is given gets said; a second flag that points back at it is what agents leave out.
 * `text`: the card's title, for the language of the names a before and an after get.
 */
export function gatherMedia<T extends MediaInput>(input: T, text: string): Omit<T, "before" | "after"> {
  const { before, after, ...rest } = input;
  const files: string[] = [];
  const compare: string[] = [];
  const optionAttach: string[] = [];
  const own = given(input.attach);
  // places (`--compare 1,2`) count the files given with --attach, so those stay first then
  const from = input.compare || input.optionAttach ? own.length : 0;

  const options = input.options?.map((o, n, all) => {
    const { name, file } = namedFile(o);
    if (!name || !isShown(file)) return o;
    files.push(`${name.slice(0, MAX_CAPTION)}=${file}`);
    // an empty choice is dropped when the card opens and takes no number
    optionAttach.push(`${given(all.slice(0, n + 1)).length}=${from + files.length}`);
    return name;
  });

  const b = given(before);
  const a = given(after);
  if (b.length !== a.length) throw new UserError(`--before and --after go in pairs: ${b.length} before, ${a.length} after`);
  const [was, is] = beforeAfter(text);
  b.forEach((spec, i) => {
    const x = namedFile(spec);
    const y = namedFile(a[i]!);
    // one name for both, or for one of them, says what the pair shows
    const shared = x.name === y.name || !x.name || !y.name ? (x.name ?? y.name) : undefined;
    const names = shared ? [`${shared}: ${was}`, `${shared}: ${is}`] : [x.name ?? was, y.name ?? is];
    files.push(`${names[0]}=${full(x.file)}`, `${names[1]}=${full(y.file)}`);
    compare.push(`${from + files.length - 1},${from + files.length}`);
  });

  const names = own.map((x) => parseAttach(x).caption ?? "");
  if (own.length === 2 && !input.compare && !input.grid && isBeforeAfter(names[0]!, names[1]!)) {
    const first = from ? 0 : files.length;
    compare.push(`${first + 1},${first + 2}`);
  }

  for (const x of own.map(parseAttach))
    if (x.caption && (IMAGE_FILE.test(x.file) || VIDEO_FILE.test(x.file)) && saysJoined(x.caption))
      throw new UserError(
        `"${x.caption}" is one picture with a before and an after in it. Give them as two files, and the human flips between them in one place or sees them side by side:\n` +
          `  --before /abs/before.png --after /abs/after.png\n` +
          `Use the two captures it was joined from, or cut it into two files of one size. If it is not such a pair (a chart, say), write a caption that says what it shows.`,
      );

  return {
    ...rest,
    options,
    attach: files.length ? (from ? [...own, ...files] : [...files, ...own]) : input.attach,
    compare: compare.length ? [...(input.compare ?? []), ...compare] : input.compare,
    optionAttach: optionAttach.length ? [...(input.optionAttach ?? []), ...optionAttach] : input.optionAttach,
  };
}

export interface MediaFlags {
  /** `--compare`: attachments shown as one comparison, by caption, file name or 1-based place */
  compare?: string[];
  /** `--option-attach`: `<choice>=<attachments>` */
  optionAttach?: string[];
  /** `--grid`: columns */
  grid?: number;
}

/** Finds one attachment by its 1-based place, its caption or its file name; fails with the names it knows. */
function resolveRef(ref: string, specs: AttachSpec[], flag: string): number {
  const r = ref.trim();
  if (/^\d+$/.test(r)) {
    const n = Number(r);
    if (n >= 1 && n <= specs.length) return n - 1;
  }
  const lower = r.toLowerCase();
  let i = specs.findIndex((s) => s.caption?.toLowerCase() === lower);
  if (i < 0) i = specs.findIndex((s) => path.basename(s.file.replace(/\\/g, "/")).toLowerCase() === lower);
  if (i >= 0) return i;
  const known = specs.map((s, k) => `${k + 1}${s.caption ? ` (${s.caption})` : ""}`).join(", ");
  throw new UserError(`${flag}: no attachment "${r}". Name one by its place, its caption or its file name: ${known || "there are no attachments"}`);
}

function refList(v: string, specs: AttachSpec[], flag: string): number[] {
  return v
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => resolveRef(x, specs, flag));
}

/**
 * The stored layout for attachments given as `specs`, or undefined when there is nothing beyond
 * the files. `options` is how many choices the card has.
 */
export function buildMedia(specs: AttachSpec[], flags: MediaFlags, options: number): CardMedia | undefined {
  const media: CardMedia = {};
  if (specs.some((s) => s.caption)) media.captions = specs.map((s) => s.caption ?? null);

  if (flags.compare?.length) {
    const used = new Set<number>();
    media.compare = flags.compare.map((v) => {
      const group = [...new Set(refList(v, specs, "--compare"))];
      if (group.length < 2) throw new UserError(`--compare needs two or more attachments, like --compare "before,after"; got "${v}"`);
      for (const i of group) {
        if (used.has(i)) throw new UserError(`--compare: attachment ${i + 1} is in two comparisons`);
        used.add(i);
      }
      return group;
    });
  }

  if (flags.optionAttach?.length) {
    if (!options) throw new UserError("--option-attach needs choices (-o)");
    const of: (number | null)[] = specs.map(() => null);
    for (const v of flags.optionAttach) {
      const m = /^\s*(\d+)\s*=\s*(.+)$/.exec(v);
      if (!m) throw new UserError(`--option-attach takes <choice>=<attachments>, like --option-attach "2=after"; got "${v}"`);
      const n = Number(m[1]);
      if (n < 1 || n > options) throw new UserError(`--option-attach: choice ${n} is not between 1 and ${options}`);
      for (const i of refList(m[2]!, specs, "--option-attach")) of[i] = n;
    }
    media.options = of;
  }

  if (flags.grid !== undefined) {
    if (!Number.isInteger(flags.grid) || flags.grid < 1 || flags.grid > MAX_GRID) throw new UserError(`--grid takes a number of columns from 1 to ${MAX_GRID}`);
    if (!specs.length) throw new UserError("--grid needs attachments");
    media.grid = flags.grid;
  }
  return Object.keys(media).length ? media : undefined;
}

/** True when `media` says something about the attachments. */
export function hasMedia(media: CardMedia | undefined): media is CardMedia {
  return !!media && !!(media.captions?.some((c) => c) || media.compare?.length || media.options?.some((o) => o) || media.grid);
}

/**
 * What an agent should hear after opening or editing a card, so the human can tell the pictures
 * apart without reading the body: printed on stderr, never blocking.
 */
export function mediaHints(card: { id: string; attach?: string[]; media?: CardMedia }): string[] {
  const shown = (card.attach ?? []).filter(isShown);
  const out: string[] = [];
  if (shown.length < 2) return out;
  const caps = card.media?.captions ?? [];
  const missing = (card.attach ?? []).filter((f, i) => isShown(f) && !caps[i]).length;
  if (missing) {
    out.push(
      `hint: ${missing} of ${shown.length} pictures, videos and sounds have no caption. Name each one where it shows: ` +
        `parawatch edit ${card.id} --attach "Now=/abs/now.png" --attach "Ring only=/abs/ring.png" (see parawatch guide attachments)`,
    );
  }
  return out;
}

/** Captioned lines for the text views (`show`), one per attachment. */
export function attachLines(attach: string[] | undefined, media: CardMedia | undefined): string[] {
  return (attach ?? []).map((f, i) => {
    const tags: string[] = [];
    const cap = media?.captions?.[i];
    const opt = media?.options?.[i];
    const group = media?.compare?.findIndex((g) => g.includes(i)) ?? -1;
    if (opt) tags.push(`choice ${opt}`);
    if (group >= 0) tags.push(`compare ${group + 1}`);
    return `${cap ? `${cap}: ` : ""}${f}${tags.length ? ` [${tags.join(", ")}]` : ""}`;
  });
}
