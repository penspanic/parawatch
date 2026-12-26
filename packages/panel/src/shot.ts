/**
 * A picture of what a comparison shows, to paste somewhere else: the pictures as they are laid out
 * on screen, at the zoom and the spot they are at, each with its name on it. It is drawn anew from
 * the files, not taken from the screen, so it is as sharp as they are and carries no buttons, and
 * nothing on screen changes while it is made.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One picture of a shot, in the pixels of the page. */
export interface ShotPart {
  /** a URL the page can load */
  src: string;
  video: boolean;
  /** the moment of a video, in seconds */
  t?: number;
  /** where the whole picture sits, and its own size */
  place: Rect;
  own: { w: number; h: number };
  /** what of it is seen */
  clip: Rect;
  label?: { text: string; right?: boolean; max: number };
}

export interface Shot {
  w: number;
  h: number;
  parts: ShotPart[];
  /** the slider's line */
  line?: number;
}

/** What one frame shows of a picture: `seen` and `place` in the same coordinates. */
export interface Seen {
  part: Omit<ShotPart, "clip" | "label"> & { label?: string };
  seen: Rect;
}

const GAP = 8;
const LABEL = { font: 12, padX: 8, h: 22, at: 8, radius: 6 };
/** the longest side of the picture made */
const MAX_SIDE = 4096;
const BACK = "#141418";

export function overlap(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
}

/** Pictures beside each other in `cols` columns, without the empty room the window left around them. */
export function gridShot(cells: Seen[], cols: number): Shot | undefined {
  const real = cells.filter((c) => c.seen.w >= 1 && c.seen.h >= 1);
  if (!real.length) return undefined;
  const n = Math.max(1, Math.min(cols, real.length));
  const w = Math.max(...real.map((c) => c.seen.w));
  const h = Math.max(...real.map((c) => c.seen.h));
  const rows = Math.ceil(real.length / n);
  const parts = real.map(({ part, seen }, i): ShotPart => {
    const x = (i % n) * (w + GAP) + (w - seen.w) / 2;
    const y = Math.floor(i / n) * (h + GAP) + (h - seen.h) / 2;
    const { label, place, ...rest } = part;
    return {
      ...rest,
      place: { ...place, x: x + place.x - seen.x, y: y + place.y - seen.y },
      clip: { x, y, w: seen.w, h: seen.h },
      label: label ? { text: label, max: seen.w - 2 * LABEL.at } : undefined,
    };
  });
  return { w: n * w + (n - 1) * GAP, h: rows * h + (rows - 1) * GAP, parts };
}

/** Two pictures over each other, cut at `line` (in the coordinates of `seen`). */
export function sliderShot(left: Seen, right: Seen, line: number): Shot | undefined {
  const x = Math.min(left.seen.x, right.seen.x);
  const y = Math.min(left.seen.y, right.seen.y);
  const w = Math.max(left.seen.x + left.seen.w, right.seen.x + right.seen.w) - x;
  const h = Math.max(left.seen.y + left.seen.h, right.seen.y + right.seen.h) - y;
  if (w < 1 || h < 1) return undefined;
  const cut = Math.min(w, Math.max(0, line - x));
  const side = (s: Seen, half: Rect, onRight: boolean): ShotPart => {
    const { label, place, ...rest } = s.part;
    return {
      ...rest,
      place: { ...place, x: place.x - x, y: place.y - y },
      clip: overlap({ ...s.seen, x: s.seen.x - x, y: s.seen.y - y }, half),
      label: label ? { text: label, right: onRight, max: w / 2 - 2 * LABEL.at } : undefined,
    };
  };
  return { w, h, line: cut, parts: [side(left, { x: 0, y: 0, w: cut, h }, false), side(right, { x: cut, y: 0, w: w - cut, h }, true)] };
}

/** How many pixels of the picture made stand for one on the page: enough for the sharpest of them. */
export function shotScale(s: Shot, dpr: number): number {
  const own = s.parts.map((p) => (p.place.w > 0 ? p.own.w / p.place.w : 0));
  return Math.min(Math.max(dpr, 1, ...own), MAX_SIDE / Math.max(s.w, s.h));
}

const WAIT_MS = 10_000;

function once(target: HTMLElement, good: string, start: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const end = (err?: Error) => {
      window.clearTimeout(timer);
      target.removeEventListener(good, ok);
      target.removeEventListener("error", bad);
      if (err) reject(err);
      else resolve();
    };
    const ok = () => end();
    const bad = () => end(new Error("a picture did not load"));
    const timer = window.setTimeout(() => end(new Error("a picture took too long to load")), WAIT_MS);
    target.addEventListener(good, ok);
    target.addEventListener("error", bad);
    start();
  });
}

/** The picture itself, or the frame of a video at its moment. Its own element, so what is on screen is left alone. */
async function load(p: ShotPart): Promise<HTMLImageElement | HTMLVideoElement> {
  const media = document.createElement(p.video ? "video" : "img");
  // a canvas gives back its picture only when every part of it was loaded this way
  media.crossOrigin = "anonymous";
  if (media instanceof HTMLVideoElement) {
    media.muted = true;
    media.preload = "auto";
    await once(media, "loadeddata", () => (media.src = p.src));
    const t = Math.min(p.t ?? 0, media.duration || 0);
    await once(media, "seeked", () => (media.currentTime = t));
  } else await once(media, "load", () => (media.src = p.src));
  return media;
}

function drawLabel(g: CanvasRenderingContext2D, s: Shot, p: ShotPart): void {
  const l = p.label!;
  const text = fitText(g, l.text, l.max - 2 * LABEL.padX);
  if (!text) return;
  const w = g.measureText(text).width + 2 * LABEL.padX;
  // on the picture's corner; the slider's right name sits on the right one, wherever the line is
  const x = l.right ? s.w - LABEL.at - w : (s.line === undefined ? p.clip.x : 0) + LABEL.at;
  const y = (s.line === undefined ? p.clip.y : 0) + LABEL.at;
  g.fillStyle = "rgba(20, 20, 24, 0.75)";
  g.beginPath();
  g.roundRect(x, y, w, LABEL.h, LABEL.radius);
  g.fill();
  g.fillStyle = "#f2f2f3";
  g.fillText(text, x + LABEL.padX, y + LABEL.h / 2 + 0.5);
}

/** The text cut with an ellipsis to fit `max` pixels. */
function fitText(g: Pick<CanvasRenderingContext2D, "measureText">, text: string, max: number): string {
  if (max <= 0) return "";
  if (g.measureText(text).width <= max) return text;
  const chars = [...text];
  while (chars.length && g.measureText(`${chars.join("")}…`).width > max) chars.pop();
  return chars.length ? `${chars.join("")}…` : "";
}

/** The shot as a PNG. */
export async function drawShot(s: Shot): Promise<Blob> {
  const media = await Promise.all(s.parts.map(load));
  try {
    const k = shotScale(s, window.devicePixelRatio || 1);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(s.w * k));
    canvas.height = Math.max(1, Math.round(s.h * k));
    const g = canvas.getContext("2d")!;
    g.scale(canvas.width / s.w, canvas.height / s.h);
    g.imageSmoothingQuality = "high";
    g.fillStyle = BACK;
    g.fillRect(0, 0, s.w, s.h);
    s.parts.forEach((p, i) => {
      if (p.clip.w <= 0 || p.clip.h <= 0) return;
      g.save();
      g.beginPath();
      g.rect(p.clip.x, p.clip.y, p.clip.w, p.clip.h);
      g.clip();
      g.drawImage(media[i]!, p.place.x, p.place.y, p.place.w, p.place.h);
      g.restore();
    });
    if (s.line !== undefined) {
      g.fillStyle = "#fff";
      g.fillRect(s.line - 1, 0, 2, s.h);
    }
    g.font = `${LABEL.font}px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
    g.textBaseline = "middle";
    for (const p of s.parts) if (p.label) drawLabel(g, s, p);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
    if (!blob) throw new Error("the picture is too large");
    return blob;
  } finally {
    for (const m of media)
      if (m instanceof HTMLVideoElement) {
        m.removeAttribute("src");
        m.load();
      }
  }
}
