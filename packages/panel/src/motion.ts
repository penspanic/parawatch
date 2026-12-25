/**
 * Movement. Rows that change place glide there, a new one drops in, an answer flies to the session
 * that waits for it, and the two layouts turn into each other. All of it goes through the browser's
 * own animations on transform and opacity, and none of it runs for someone who asked their system
 * for less motion, or while the window is hidden.
 */

/** A damped spring as a CSS `linear()` easing. */
export function spring(bounce: number, points = 28): string {
  const out: string[] = [];
  const damping = 7.5 - bounce * 4;
  const swing = 6 + bounce * 6;
  for (let i = 0; i <= points; i++) {
    const t = i / points;
    out.push((1 - Math.exp(-damping * t) * Math.cos(swing * t) * (1 - t * t * t)).toFixed(4));
  }
  return `linear(0, ${out.slice(1, -1).join(", ")}, 1)`;
}

export const SOFT = spring(0.1);
export const LIVELY = spring(0.55);
const OUT = "cubic-bezier(.2,.8,.2,1)";

/** No motion: asked for by the system, or nobody is there to see it. */
export function still(): boolean {
  if (typeof document === "undefined" || document.hidden) return true;
  return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

const RESTING = "pw-resting";
/** Fired on the document when the page may move again. */
export const MOVES = "pw:moves";

/** Hold what moves without end on the page (`true`), while something covers it, and let it go on. */
export function rest(doc: Document, on: boolean): void {
  doc.body.classList.toggle(RESTING, on);
  if (!on) doc.dispatchEvent(new Event(MOVES));
}

export function resting(): boolean {
  return document.body.classList.contains(RESTING);
}

function play(el: Element, frames: Keyframe[], opts: KeyframeAnimationOptions): Animation | undefined {
  if (still() || typeof el.animate !== "function") return undefined;
  try {
    return el.animate(frames, opts);
  } catch {
    // an engine without linear() easing
    return el.animate(frames, { ...opts, easing: OUT });
  }
}

interface Spot {
  box: DOMRect;
  el: HTMLElement;
}
export type Spots = Map<string, Spot>;

/** Where every marked row is now. A mark is `list|key`; rows only move within their own list. */
export function spots(root: HTMLElement): Spots {
  const out: Spots = new Map();
  if (still()) return out;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-flip]"))) out.set(el.dataset.flip!, { box: el.getBoundingClientRect(), el });
  return out;
}

const listOf = (mark: string) => mark.slice(0, mark.indexOf("|"));

/** After a redraw: glide what moved, drop in what is new, fade what left. */
export function settle(root: HTMLElement, before: Spots): void {
  if (!before.size || still()) return;
  const lists = new Set([...before.keys()].map(listOf));
  const seen = new Set<string>();
  const order = new Map<string, number>();
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-flip]"))) {
    const mark = el.dataset.flip!;
    seen.add(mark);
    const list = listOf(mark);
    const was = before.get(mark);
    if (was) {
      const now = el.getBoundingClientRect();
      const dx = was.box.left - now.left;
      const dy = was.box.top - now.top;
      if (!was.box.width || !now.width || (Math.abs(dx) < 1 && Math.abs(dy) < 1)) continue;
      play(el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 460, easing: SOFT });
    } else if (lists.has(list)) {
      // arrived while the list was on screen
      play(el, [{ opacity: 0, transform: "translateY(-18px) scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 620, easing: LIVELY });
      el.classList.add("is-new");
      setTimeout(() => el.classList.remove("is-new"), 2600);
    } else {
      // the whole list just came on screen: its rows follow one another in
      const i = order.get(list) ?? 0;
      order.set(list, i + 1);
      if (i < 16) play(el, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 340, delay: i * 22, easing: OUT, fill: "backwards" });
    }
  }
  const now = new Set([...seen].map(listOf));
  let ghosts = 0;
  for (const [mark, was] of before) {
    if (seen.has(mark) || !now.has(listOf(mark)) || !was.box.width || ghosts++ > 6) continue;
    ghost(was);
  }
}

/** What left fades where it was, outside the page, so nothing waits for it. */
function ghost(was: Spot): void {
  if (typeof was.el.animate !== "function") return;
  const g = was.el.cloneNode(true) as HTMLElement;
  g.removeAttribute("data-flip");
  g.removeAttribute("data-key");
  g.setAttribute("aria-hidden", "true");
  g.classList.add("pw-ghost");
  g.style.cssText += `;left:${was.box.left}px;top:${was.box.top}px;width:${was.box.width}px;height:${was.box.height}px`;
  (document.querySelector(".pw-panel") ?? document.body).appendChild(g);
  const a = play(g, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(26px) scale(.97)" }], { duration: 240, easing: "ease-in" });
  if (a) a.onfinish = a.oncancel = () => g.remove();
  else g.remove();
}

/** Send a small label along an arc from where the human pressed to who gets it, which then rings. */
export function fly(from: DOMRect | undefined, to: HTMLElement | null | undefined, text: string, panel: HTMLElement): void {
  if (!from || still() || typeof panel.animate !== "function") return;
  const chip = document.createElement("div");
  chip.className = "pw-fly";
  chip.setAttribute("aria-hidden", "true");
  chip.textContent = text;
  panel.appendChild(chip);
  const me = chip.getBoundingClientRect();
  const a = { x: from.left + from.width / 2 - me.width / 2, y: from.top + from.height / 2 - me.height / 2 };
  const target = to?.getBoundingClientRect();
  const seen = target && target.width > 0 && target.bottom > 0 && target.top < window.innerHeight;
  const b = seen ? { x: target.left + Math.min(target.width / 2, 90) - me.width / 2, y: target.top + target.height / 2 - me.height / 2 } : { x: a.x + 120, y: -60 };
  const lift = Math.min(150, 40 + Math.abs(b.x - a.x) * 0.16);
  const mid = { x: (a.x + b.x) / 2, y: Math.min(a.y, b.y) - lift };
  const frames: Keyframe[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const u = 1 - t;
    const x = u * u * a.x + 2 * u * t * mid.x + t * t * b.x;
    const y = u * u * a.y + 2 * u * t * mid.y + t * t * b.y;
    const s = t < 0.12 ? 0.8 + (t / 0.12) * 0.25 : 1.05 - (t - 0.12) * 0.62;
    frames.push({ transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${s.toFixed(3)})`, opacity: t > 0.9 ? (1 - t) * 10 : 1 });
  }
  const run = play(chip, frames, { duration: 680, easing: "cubic-bezier(.45,.05,.35,1)" });
  const done = () => {
    chip.remove();
    if (seen && to?.isConnected) ring(to);
  };
  if (run) {
    run.onfinish = done;
    run.oncancel = () => chip.remove();
  } else done();
}

/** Pulse a ring around something, so the eye finds it. */
export function ring(el: HTMLElement): void {
  el.classList.remove("is-hit");
  void el.offsetWidth;
  el.classList.add("is-hit");
  setTimeout(() => el.classList.remove("is-hit"), 1400);
}

type Transitions = Document & { startViewTransition?: (fn: () => void) => { finished: Promise<void>; ready: Promise<void> } };

/**
 * Change the whole screen, with what both screens show travelling from its old place to its new
 * one. `change` always runs, at once where the browser cannot do this.
 */
export function morph(root: HTMLElement, change: () => void): void {
  const doc = document as Transitions;
  if (still() || !doc.startViewTransition) return change();
  const named: HTMLElement[] = [];
  /** what opens, or was open: it travels over everything else, both ways */
  const front = new Set<string>();
  const name = () => {
    const used = new Set<string>();
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-morph]"))) {
      const key = el.dataset.morph!;
      if (used.has(key) || used.size > 60) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || r.bottom < 0 || r.top > window.innerHeight) continue;
      used.add(key);
      el.style.setProperty("view-transition-name", `pw-${key.replace(/[^a-zA-Z0-9]/g, (c) => `_${c.charCodeAt(0).toString(36)}`)}`);
      if (el.classList.contains("pw-detail")) front.add(key);
      if (front.has(key)) el.style.setProperty("view-transition-class", "pw-front");
      named.push(el);
    }
  };
  const clear = () => {
    for (const el of named.splice(0)) {
      el.style.removeProperty("view-transition-name");
      el.style.removeProperty("view-transition-class");
    }
  };
  name();
  const t = doc.startViewTransition(() => {
    clear();
    change();
    name();
  });
  t.ready.catch(() => undefined);
  void t.finished.catch(() => undefined).then(clear);
}

/** Lean a picture card toward the pointer by a few degrees. */
export function tilt(e: PointerEvent): void {
  const el = e.currentTarget as HTMLElement;
  if (e.pointerType !== "mouse" || still()) return;
  const r = el.getBoundingClientRect();
  el.style.setProperty("--rx", `${((0.5 - (e.clientY - r.top) / r.height) * 4).toFixed(2)}deg`);
  el.style.setProperty("--ry", `${(((e.clientX - r.left) / r.width - 0.5) * 4).toFixed(2)}deg`);
}
export function level(e: PointerEvent): void {
  const el = e.currentTarget as HTMLElement;
  el.style.removeProperty("--rx");
  el.style.removeProperty("--ry");
}
