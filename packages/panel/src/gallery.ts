/**
 * The pictures and videos a card carries: in rows that keep their shapes, in a grid of one size, or
 * as a comparison that switches between its pictures. Built once per card and left alone by later
 * redraws, so a playing video keeps playing.
 */
import type { Card } from "./types";
import { basename, isMedia, IMAGE, VIDEO } from "./files";
import { gridShot, type Shot } from "./shot";
import { openViewer, type ViewMode } from "./viewer";

/** What the gallery needs from the panel. */
export interface GalleryContext {
  mediaUrl(file: string): Promise<string | undefined>;
  /** loadable URLs found so far, for the viewer */
  urls: Map<string, string>;
  open(target: string): void;
  icon(el: HTMLElement, name: string): void;
  menu(el: HTMLElement, file: string): void;
  /** the menu for a picture, with what is shown now to copy */
  mediaMenu(e: MouseEvent, file: string, shot: Shot | undefined): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, parent?: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

const MEDIA_GAP = 6;
/** the caption strip under a picture */
const MEDIA_FOOT = 24;
/** the narrowest a grid cell gets before the grid drops a column */
const GRID_MIN = 170;

/** lays the rows out again when the panel changes width */
const sizes = new ResizeObserver((entries) => {
  for (const e of entries) layoutMedia(e.target as HTMLElement);
});
/** per comparison cell: show the picture of a choice, or (undefined) the one shown before */
const flips = new WeakMap<HTMLElement, (n: number | undefined) => void>();

/**
 * A justified gallery: items keep their aspect ratio and share rows of one height that fill the
 * width. A row that is still too tall takes the item that brings it closest to the target height,
 * preferring the next one in order, so a tall video gets a neighbour instead of empty space and
 * nothing shrinks to a sliver. A lone item is capped so it does not take the whole window.
 */
export function layoutMedia(row: HTMLElement): void {
  const width = row.clientWidth;
  if (row.classList.contains("is-grid")) {
    // the columns the card asked for, fewer when the panel is too narrow for them to be read
    const want = Number(row.dataset.cols) || 2;
    if (width) row.style.setProperty("--pw-grid-cols", String(Math.max(1, Math.min(want, Math.floor((width + MEDIA_GAP) / (GRID_MIN + MEDIA_GAP))))));
    return;
  }
  const items = Array.from(row.children) as HTMLElement[];
  if (!width || !items.length) return;
  // a video shown full screen from this row: moving its cell now would take it out of full screen
  // (the row changes size as it leaves), so the row is laid out again once it comes back
  const full = typeof document !== "undefined" ? document.fullscreenElement : null;
  if (full && row.contains(full)) return;
  const order: HTMLElement[] = [];
  const target = Math.max(200, Math.min(300, width * 0.55));
  const cap = items.length === 1 ? 520 : target * 1.35;
  const ratio = (i: HTMLElement) => Number(i.dataset.ar) || 1.6;
  const height = (line: HTMLElement[]) => (width - MEDIA_GAP * (line.length - 1)) / line.reduce((n, i) => n + ratio(i), 0);
  const rest = [...items];
  while (rest.length) {
    const line = [rest.shift()!];
    while (rest.length) {
      const now = Math.min(height(line), cap);
      if (now <= target * 1.15) break;
      let pick = -1;
      let best = Math.abs(now - target);
      rest.forEach((c, k) => {
        const score = Math.abs(height([...line, c]) - target) + k * 8;
        if (score < best) {
          best = score;
          pick = k;
        }
      });
      if (pick < 0) break;
      line.push(rest.splice(pick, 1)[0]!);
    }
    const h = Math.min(height(line), cap);
    for (const i of line) {
      i.style.width = `${Math.floor(ratio(i) * h)}px`;
      // a caption strip sits under the picture, outside its shape
      i.style.height = `${Math.floor(h) + (i.dataset.foot ? MEDIA_FOOT : 0)}px`;
      order.push(i); // rows are placed in order, so a pulled-forward item moves up
    }
  }
  // move only the cells that are out of place: taking a cell out of the page, even to put it back,
  // stops its video and ends its full screen
  let at = row.firstElementChild;
  for (const i of order) {
    if (i === at) at = at.nextElementSibling;
    else row.insertBefore(i, at);
  }
}

/** A file that is not a picture, or a picture that would not load: a button that opens it. */
function fileLink(ctx: GalleryContext, f: string): HTMLElement {
  const b = el("button", "pw-ref pw-file");
  ctx.icon(el("span", "pw-icon", undefined, b), "paperclip");
  el("span", undefined, basename(f), b);
  b.title = f;
  b.onclick = () => ctx.open(f);
  ctx.menu(b, f);
  return b;
}

/** The picture a cell shows now, or the frame its video is at, with its name. */
function shotOf(ctx: GalleryContext, media: HTMLImageElement | HTMLVideoElement | undefined, file: string, label: string): Shot | undefined {
  const src = ctx.urls.get(file);
  if (!media || !src) return undefined;
  const video = media instanceof HTMLVideoElement;
  const own = video ? { w: media.videoWidth, h: media.videoHeight } : { w: media.naturalWidth, h: media.naturalHeight };
  const w = media.clientWidth;
  if (!own.w || !w) return undefined;
  // whole, at the width it has in the card: the cell may show it a pixel cut or with bars beside it
  const place = { x: 0, y: 0, w, h: (w * own.h) / own.w };
  return gridShot([{ part: { src, video, t: video ? media.currentTime : undefined, place, own, label: label || undefined }, seen: place }], 1);
}

/**
 * Fill `row` with `files`, each with its caption and the number of the choice it belongs to. The
 * viewer opened from one goes through `among`, when the card shows more pictures than these.
 */
export function buildMedia(ctx: GalleryContext, files: string[], row: HTMLElement, c?: Card, among?: string[]): void {
  const m = c?.media;
  const all = c?.attach ?? files;
  const at = (f: string) => all.indexOf(f);
  const caption = (f: string) => m?.captions?.[at(f)] || undefined;
  const option = (f: string) => m?.options?.[at(f)] || undefined;
  // cells in the order of their first attachment: a comparison takes the place of its first picture
  const cells: string[][] = [];
  const done = new Set<string>();
  for (const f of files) {
    if (done.has(f)) continue;
    const group = m?.compare?.find((g) => g.includes(at(f)));
    const members = group ? group.map((i) => all[i]!).filter((x) => files.includes(x) && !done.has(x)) : [f];
    for (const x of members) done.add(x);
    cells.push(members);
  }
  const order = among ?? cells.flat();
  const grid = m?.grid && m.grid > 0 ? Math.min(m.grid, cells.length) : 0;
  if (grid) {
    row.classList.add("is-grid");
    row.dataset.cols = String(grid);
    row.style.setProperty("--pw-grid-cols", String(grid));
  }
  sizes.observe(row);
  const chosen = c?.answers.find((a) => a.by === "human" && a.choice !== undefined && !a.late)?.choice;

  for (const members of cells) {
    const item = el("div", members.length > 1 ? "pw-media-item pw-compare" : "pw-media-item", undefined, row);
    const frame = el("div", "pw-media-frame", undefined, item);
    const opts = [...new Set(members.map(option).filter((o): o is number => !!o))];
    if (opts.length) item.dataset.option = opts.join(" ");
    if (chosen && opts.includes(chosen)) item.classList.add("is-chosen");
    const fit = (w: number, h: number) => {
      if (!(w > 0 && h > 0) || item.dataset.ar) return;
      item.dataset.ar = String(w / h);
      if (grid) frame.style.aspectRatio = `${w} / ${h}`;
      else layoutMedia(row);
    };
    const layers: (HTMLImageElement | HTMLVideoElement)[] = [];
    const tabs: HTMLButtonElement[] = [];
    let current = 0;
    const select = (k: number) => {
      if (k === current || !layers[k]) return;
      const was = layers[current];
      current = k;
      layers.forEach((l, j) => (l.hidden = j !== k));
      tabs.forEach((b, j) => b.classList.toggle("is-on", j === k));
      item.title = members[k]!;
      // each video keeps its own place: the next starts from its beginning, not where the last was
      // left. Seeing the same moment of both is what side by side and the slider are for
      const now = layers[k];
      if (was instanceof HTMLVideoElement && now instanceof HTMLVideoElement && !was.paused && !was.ended) {
        was.pause();
        void now.play().catch(() => {});
      }
    };

    // the strip under the picture: its caption, or a comparison's pictures as tabs
    const caps = members.map(caption);
    if (members.length > 1 || caps[0] || option(members[0]!)) {
      item.dataset.foot = "1";
      const foot = el("div", members.length > 1 ? "pw-media-foot pw-media-tabs" : "pw-media-foot", undefined, item);
      members.forEach((f, k) => {
        const o = option(f);
        const label = caps[k] ?? (members.length > 1 ? String(k + 1) : undefined);
        const part = members.length > 1 ? el("button", k === 0 ? "pw-media-tab is-on" : "pw-media-tab", undefined, foot) : foot;
        if (o) el("span", "pw-media-opt", String(o), part).title = `Choice ${o}`;
        if (label) el("span", "pw-media-cap-text", label, part);
        part.title = `${caps[k] ?? basename(f)}${members.length > 1 ? ` (${k + 1} of ${members.length})` : ""}\n${f}`;
        if (part instanceof HTMLButtonElement) {
          tabs.push(part);
          part.onclick = (e) => {
            e.stopPropagation();
            select(k);
          };
        }
      });
    }
    // a choice the pointer is on shows its own picture in a comparison, and the one before comes back after
    let resting = 0;
    flips.set(item, (n) => {
      if (n === undefined) return select(resting);
      resting = current;
      const k = members.findIndex((f) => option(f) === n);
      if (k >= 0) select(k);
    });
    item.title = members[0]!;
    item.addEventListener("contextmenu", (e) => ctx.mediaMenu(e, members[current]!, shotOf(ctx, layers[current], members[current]!, [option(members[current]!), caps[current]].filter(Boolean).join(" · "))));

    members.forEach((f, k) => {
      if (!isMedia(f)) {
        frame.appendChild(fileLink(ctx, f));
        return;
      }
      const video = VIDEO.test(f);
      const media = video ? el("video", "pw-media-video", undefined, frame) : el("img", "pw-media-img", undefined, frame);
      layers[k] = media;
      media.hidden = k !== 0;
      if (video) media.addEventListener("loadedmetadata", () => fit((media as HTMLVideoElement).videoWidth, (media as HTMLVideoElement).videoHeight));
      else media.addEventListener("load", () => fit((media as HTMLImageElement).naturalWidth, (media as HTMLImageElement).naturalHeight));
      if (video) {
        (media as HTMLVideoElement).controls = true;
        (media as HTMLVideoElement).preload = "metadata";
        // the file is already on this machine; its own menu (right click) has the file actions
        media.setAttribute("controlslist", "nodownload noremoteplayback");
      } else (media as HTMLImageElement).alt = caption(f) ?? basename(f);
      void ctx.mediaUrl(f).then((url) => {
        if (url) {
          media.src = url;
          ctx.urls.set(f, url);
        } else media.replaceWith(fileLink(ctx, f));
      });
      if (!video) media.onclick = () => openView(ctx, order, f, c);
    });
    // a comparison opens all at once in the viewer, side by side (and from there as a slider)
    if (members.filter((f) => IMAGE.test(f) || VIDEO.test(f)).length > 1) {
      const b = el("button", "pw-media-expand pw-media-compare", undefined, frame);
      ctx.icon(b, "columns-2");
      b.title = "Compare side by side";
      b.setAttribute("aria-label", `Compare ${members.map((f) => caption(f) ?? basename(f)).join(", ")} side by side`);
      b.onclick = (e) => {
        e.stopPropagation();
        const l = layers[current];
        if (l instanceof HTMLVideoElement) l.pause();
        openView(ctx, order, members[current]!, c, "side");
      };
    }
    // a picture opens in the viewer over the window; a video plays where it is and has a button for it
    if (layers.some((l) => l instanceof HTMLVideoElement)) {
      const b = el("button", "pw-media-expand", undefined, frame);
      ctx.icon(b, "maximize-2");
      b.title = "View larger";
      b.setAttribute("aria-label", `View ${caption(members[0]!) ?? basename(members[0]!)} larger`);
      b.onclick = (e) => {
        e.stopPropagation();
        const l = layers[current];
        if (l instanceof HTMLVideoElement) l.pause();
        openView(ctx, order, members[current]!, c);
      };
    }
  }
}

/** Light the pictures that belong to choice `n` under `box`, and dim the rest; undefined undoes it. */
export function lightChoice(box: ParentNode | null | undefined, n: number | undefined): void {
  if (!box?.querySelector(".pw-media-item[data-option]")) return;
  box.querySelectorAll<HTMLElement>(".pw-media-item").forEach((i) => {
    const on = n !== undefined && (i.dataset.option ?? "").split(" ").includes(String(n));
    i.classList.toggle("is-lit", on);
    i.classList.toggle("is-dim", n !== undefined && !on);
    flips.get(i)?.(n);
  });
}

/** Open the viewer on `file`, with the other pictures and videos of the same card beside it. */
export function openView(ctx: GalleryContext, files: string[], file: string, c?: Card, mode?: ViewMode): void {
  const all = c?.attach ?? files;
  const at = (f: string) => all.indexOf(f);
  const items = files
    .filter((f) => isMedia(f) && ctx.urls.has(f))
    .map((f) => {
      const g = c?.media?.compare?.findIndex((x) => x.includes(at(f))) ?? -1;
      const o = c?.media?.options?.[at(f)] || undefined;
      return { file: f, src: ctx.urls.get(f)!, video: VIDEO.test(f), caption: c?.media?.captions?.[at(f)] || undefined, group: g >= 0 ? g : undefined, option: o };
    });
  const start = items.findIndex((x) => x.file === file);
  if (start < 0) {
    ctx.open(file);
    return;
  }
  openViewer(
    document,
    items,
    start,
    {
      icon: (e, name) => ctx.icon(e, name),
      openExternal: (f) => ctx.open(f),
      menu: (e, f, shot) => ctx.mediaMenu(e, f, shot),
    },
    { mode },
  );
}
