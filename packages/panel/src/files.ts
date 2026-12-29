/** File names and kinds, as the cards show them. */
export const IMAGE = /\.(png|jpe?g|gif|webp|svg|heic|avif)$/i;
export const VIDEO = /\.(mp4|mov|m4v|webm)$/i;
/** What Chromium and Safari play; the rest opens in the system's player. */
export const SOUND = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i;
export const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

export const isMedia = (f: string) => IMAGE.test(f) || VIDEO.test(f);
/** a sound file, not a link to one */
export const isSound = (f: string) => SOUND.test(f) && !URL_RE.test(f);

export function basename(p: string): string {
  if (URL_RE.test(p)) {
    try {
      const u = new URL(p);
      return u.host + (u.pathname.length > 1 ? u.pathname : "");
    } catch {
      return p;
    }
  }
  // a path from a Windows machine keeps its backslashes on a Mac
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

/** The text without a leading `---` frontmatter block. */
export function stripFrontmatter(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? text.slice(m[0].length).replace(/^\s*\n/, "") : text;
}
