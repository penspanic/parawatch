import { boardModel, MARKS, type BoardRow, type Mark } from "./board";
import { settingsFull, settingsLine } from "../../../src/core/model.js";
import { serviceName, siteForPr, siteForRun } from "../../../src/core/sites.js";
import { inboxReason, newsWords } from "../../../src/core/words.js";
import { ago, clean, groupRuns, OTHER, type FoldNode, type Group, type RunNode } from "./tree";
import type { Backend, Card, DeployView, InboxThread, IssueView, Listener, NewsItem, PrView, Reply, Run, Snapshot } from "./types";
import { openViewer, type ViewMode } from "./viewer";
import { runLabel, runLabelText, type RunTitles } from "./runTitle";
import { ChatPane } from "./chat";
import { splitInlineList } from "./inlineList";
import { linkRefs, refPieces, type RefContext } from "./refs";

/** What the panel needs from its host (the desktop app, or the harness page). */
export interface PanelHost {
  renderMarkdown(md: string, el: HTMLElement): void;
  icon(el: HTMLElement, name: string): void;
  /** a short message; `copy` is what its Copy button copies when that is not the message itself */
  notice(message: string, copy?: string): void;
  /** Ask for a fresh snapshot now. */
  refresh(): void;
  /** Read the sources again now (GitHub too), then refresh; the Refresh button. Hosts without it only refresh. */
  reload?(): Promise<void>;
  /** Add the host's own controls to the end of the status row (the desktop app's settings). */
  decorateHead?(row: HTMLElement): void;
}

interface Draft {
  note: string;
  attach: string[];
}

const KIND_LABEL: Record<Card["kind"], string> = { decide: "Decide", try: "Try", block: "Blocked", todo: "To do" };
const KIND_ICON: Record<Card["kind"], string> = { decide: "split", try: "eye", block: "hand", todo: "list-checks" };
/** Spans the agent chart can show, in minutes; the runs' `activity` goes back a day. */
export const CHART_SPANS = [30, 60, 180, 360, 720, 1440];
const DEFAULT_SPAN = 60;
/** The share of a chart row the names take, by default and at the ends of the divider. */
const WHO_DEFAULT = 0.42;
const WHO_MIN = 0.15;
const WHO_MAX = 0.8;
const KIND_ORDER: Card["kind"][] = ["block", "decide", "try", "todo"];
const DAY = 24 * 60 * 60 * 1000;
/** Lines the recent news shows at most. */
const NEWS_SHOWN = 40;
const NEWS_TONE: Partial<Record<string, string>> = { ci_failed: "bad", conflict: "bad", changes_requested: "bad", queue_removed: "bad", rejected: "bad", failed: "bad", merged: "good", approved: "good", ci_passed: "good", succeeded: "good" };

/** When the matter came up: `since` when it is older than the card, else when the card opened. */
function cardStart(c: Card): string {
  return c.since && c.since < c.openedAt ? c.since : c.openedAt;
}

/**
 * The waits an answer to this card would wake now (the CLI's `listenersFor`). A card whose session
 * has ended, or that no session opened, reaches the project's lead only (`lead` in the snapshot).
 */
function waitingFor(c: Card, ls: Listener[]): Listener[] {
  const same = (x?: string, y?: string) => !!x && !!y && (x.startsWith(y) || y.startsWith(x));
  return ls.filter((l) =>
    l.card
      ? l.card === c.id
      : l.scope === "session"
        ? c.session && same(l.session, c.session)
          ? true
          : (!c.session || !!c.ownerEnded) && same(l.session, c.lead)
        : !l.project || l.project === c.project,
  );
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
const STATE_LABEL: Record<Run["state"], string> = {
  working: "working",
  waiting: "waiting",
  idle: "idle",
  done: "done",
  stalled: "stalled",
  failed: "failed",
  unknown: "unknown",
};
const IMAGE = /\.(png|jpe?g|gif|webp|svg|heic|avif)$/i;
const VIDEO = /\.(mp4|mov|m4v|webm)$/i;
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, parent?: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

/** How much of an approval shows before its details, and how many preview lines show folded. */
const ACTION_CHARS = 120;
const PREVIEW_LINES = 6;

/** The text without a leading `---` frontmatter block. */
function stripFrontmatter(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? text.slice(m[0].length).replace(/^\s*\n/, "") : text;
}

/** Local clock time, as in "14:05". */
function clock(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function basename(p: string): string {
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

const MEDIA_GAP = 6;
/** the caption strip under a picture */
const MEDIA_FOOT = 24;
/** the narrowest a grid cell gets before the grid drops a column */
const GRID_MIN = 170;

/**
 * A justified gallery: items keep their aspect ratio and share rows of one height that fill the
 * width. A row that is still too tall takes the item that brings it closest to the target height,
 * preferring the next one in order, so a tall video gets a neighbour instead of empty space and
 * nothing shrinks to a sliver. A lone item is capped so it does not take the whole window.
 */
/**
 * Redrawing the cards keeps what did not change. The column is built again from the snapshot into
 * a detached copy, then the copy is laid onto what is on screen: a card, row or section that looks
 * the same as before keeps its element, so the caret, a Korean syllable being composed, a playing
 * video, an open fold and the scroll position stay where they were; only what changed is swapped.
 * Sections are walked into, and everything else is matched by its key (card, row, section) or, with
 * no key, by its place. How a node looked when it was drawn is kept apart from the live DOM, which
 * hover and folding change.
 */
const drawn = new WeakMap<Node, string>();

function nodeKey(n: Node): string | undefined {
  if (!(n instanceof HTMLElement)) return undefined;
  const d = n.dataset;
  if (d.sec) return `sec:${d.sec}`;
  if (d.cardId) return `card:${d.cardId}:${n.classList.contains("pw-card-past") ? "past" : "open"}`;
  if (d.focus) return `row:${d.focus}`;
  return undefined;
}

function isSection(n: Node): n is HTMLElement {
  return n instanceof HTMLElement && (n.classList.contains("pw-fold-group") || n.classList.contains("pw-fold-body"));
}

function sameKind(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false;
  if (!(a instanceof HTMLElement) || !(b instanceof HTMLElement)) return true;
  return a.tagName === b.tagName && a.classList[0] === b.classList[0];
}

/** How a node looked when it was drawn, without the ages that tick on their own. */
function looks(n: Node): string {
  const known = drawn.get(n);
  if (known !== undefined) return known;
  let text: string;
  if (n instanceof Element) {
    const copy = n.cloneNode(true) as Element;
    for (const a of [copy, ...Array.from(copy.querySelectorAll("[data-since]"))]) if ((a as HTMLElement).dataset?.since) a.textContent = "";
    text = copy.outerHTML;
  } else text = n.textContent ?? "";
  drawn.set(n, text);
  return text;
}

/** Remember how a node and everything under it looked when drawn, before anyone touches it. */
function remember(n: Node): void {
  if (isSection(n)) for (const k of Array.from(n.childNodes)) remember(k);
  else looks(n);
}

/** The text field the human is typing in, if any. */
export function typingIn(): HTMLElement | undefined {
  const a = document.activeElement as HTMLElement | null;
  if (!a) return undefined;
  if (a instanceof HTMLTextAreaElement || a.isContentEditable) return a;
  if (a instanceof HTMLInputElement && !["button", "checkbox", "radio", "submit", "range", "color", "file"].includes(a.type)) return a;
  return undefined;
}

/**
 * Lay `next` (a detached, freshly drawn copy) onto `live`. Returns true when a changed node was
 * left as it was because the human is typing in it; draw again once they stop.
 */
export function reconcile(live: HTMLElement, next: HTMLElement): boolean {
  let held = false;
  const typing = typingIn();
  const old = Array.from(live.childNodes);
  // a queue per key, so two nodes that share one (the same card id from two machines) both match
  const byKey = new Map<string, Node[]>();
  for (const o of old) {
    const k = nodeKey(o);
    if (k) byKey.set(k, [...(byKey.get(k) ?? []), o]);
  }
  const loose = old.filter((o) => !nodeKey(o));
  let li = 0;
  const used = new Set<Node>();
  const placed: Node[] = [];
  for (const n of Array.from(next.childNodes)) {
    const k = nodeKey(n);
    let was: Node | undefined;
    if (k) was = byKey.get(k)?.shift();
    else if (loose[li] && sameKind(loose[li]!, n)) was = loose[li++];
    let use: Node = n;
    if (was && !used.has(was) && sameKind(was, n)) {
      if (isSection(was) && isSection(n)) {
        // a section: take its new look (counts, folded or not) and walk into it
        for (const a of Array.from(was.attributes)) if (!n.hasAttribute(a.name)) was.removeAttribute(a.name);
        for (const a of Array.from(n.attributes)) if (was.getAttribute(a.name) !== a.value) was.setAttribute(a.name, a.value);
        if (reconcile(was, n)) held = true;
        use = was;
      } else if (looks(was) === looks(n)) use = was;
      else if (typing && was.contains(typing)) {
        held = true;
        use = was;
      }
    }
    if (use === n) remember(n);
    used.add(use);
    placed.push(use);
  }
  for (const o of old) if (!used.has(o)) o.parentNode?.removeChild(o);
  // move only what is out of order, so the node being typed in stays put
  let at: ChildNode | null = live.firstChild;
  for (const u of placed) {
    if (u === at) at = at.nextSibling;
    else live.insertBefore(u, at);
  }
  return held;
}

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

/** What a pull request waits on, as its row and a lane's chip say it. */
/** how long a new pull request on the human's turn must be on screen to count as seen */
const SEEN_AFTER_MS = 2000;

function prWait(p: PrView): string {
  const review = p.reviewRequested && !p.mine;
  if (p.ignored) return `${p.waitingOn}, ignored`;
  const wait = p.yourTurn ? `your ${p.yourTurn}` : review ? "your review" : p.waitingOn + (p.who?.length && (p.waitingOn === "review" || p.waitingOn === "changes requested") ? ` (${p.who.join(", ")})` : "");
  if (!p.stalled) return wait;
  return p.waitingOn === "merge held" ? "merge held, stuck" : `stuck in ${wait}`;
}

/** a lane chip's word for what a pull request waits on */
const PR_SHORT: Record<string, string> = {
  "changes requested": "changes",
  "CI failed": "CI failed",
  "merge queue": "queue",
  "merge held": "held",
  "no reviewer": "no reviewer",
};

/** the chip's color: others to act (review), the agent to act (bad), or just time (wait) */
const PR_TONE: Record<string, string> = {
  review: "review",
  "no reviewer": "bad",
  "changes requested": "bad",
  "CI failed": "bad",
  conflict: "bad",
  "merge held": "held",
};

export class Panel {
  private snapshot?: Snapshot;
  private error?: string;
  private drafts = new Map<string, Draft>();
  /** folds the human opened (a preview shown whole, an action's details), kept across redraws */
  private unfolded = new Set<string>();
  private busy = new Set<string>();
  private expanded = new Set<string>();
  /** answered and closed cards the human opened to read again */
  private reopened = new Set<string>();
  /** where the human opened the help on picking a lead: "stranded", or a card id */
  private helpOpen = new Set<string>();
  /** lays the media rows out again when the window changes width */
  private mediaSize = new ResizeObserver((entries) => {
    for (const e of entries) layoutMedia(e.target as HTMLElement);
  });
  /** loadable URLs of the pictures and videos shown on cards, for the viewer */
  private mediaUrls = new Map<string, string>();
  /** per comparison cell: show the picture of a choice, or (undefined) the one shown before */
  private choiceFlip = new WeakMap<HTMLElement, (n: number | undefined) => void>();
  /** site icons by site; "" when there is none, so it is not asked for again */
  private siteIcons = new Map<string, string>();
  /** which of a session's name and its claimed work the lists show */
  private runTitles: RunTitles = "both";
  private collapsed = loadCollapsed();
  /** how far back the agent chart reaches, in minutes */
  private span = loadSpan();
  /** the share of a chart row the names take; the rest is the lane */
  private who = loadWho();
  /** while the human drags the divider, redraws of the chart wait */
  private dragging = false;
  /** the issues set aside show under the ones assigned */
  private showAside = false;
  /** deployments whose Approve or Reject was pressed once and waits for the second press */
  private deployConfirm = new Map<string, "approved" | "rejected">();
  private deploySending = new Set<string>();
  private cardsSig = "";
  /** a changed card was left as it was because the human is typing in it */
  private heldCards = false;
  /** an input method is putting a syllable together in a field on the cards */
  private composing = false;
  /** a mouse button or finger is down on the cards: a redraw waits so the click lands */
  private pressing = false;
  private head: HTMLElement;
  private cardsEl: HTMLElement;
  private agentsEl: HTMLElement;
  private boardEl: HTMLElement;
  /** the chart and the cards: where the human answers */
  private feedEl: HTMLElement;
  /** what a narrow window shows; a wide one shows both side by side */
  private mode: "board" | "feed" = loadView();
  private split = false;
  /** the board shows only this kind of line, when the human picked one in its summary */
  private boardFilter?: Mark;
  /** projects whose quiet sessions the human unfolded on the board */
  private boardOpen = new Set<string>();
  private sizer = new ResizeObserver(() => this.layout());
  /** the Codex conversation shown in place of the board and the feed, while one is open */
  private chat?: ChatPane;
  private chatDrafts = new Map<string, string>();

  private seenTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private root: HTMLElement,
    private backend: Backend,
    private host: PanelHost,
  ) {
    root.classList.add("pw-panel");
    root.replaceChildren();
    this.head = el("div", "pw-head", undefined, root);
    // every project at a glance; beside the feed when the window is wide enough
    this.boardEl = el("div", "pw-board", undefined, root);
    this.feedEl = el("div", "pw-feed", undefined, root);
    // what the agents are doing sits on top, as a chart; what needs you follows
    this.agentsEl = el("div", "pw-agents", undefined, this.feedEl);
    this.cardsEl = el("div", "pw-cards", undefined, this.feedEl);
    this.holdForTheHuman();
    // a pull request on the human's turn is seen once the window is in front and it is on screen
    const look = () => this.watchSeen();
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    this.feedEl.addEventListener("scroll", look, { passive: true });
    root.addEventListener("scroll", look, { passive: true });
    this.layout();
    this.sizer.observe(root);
    this.renderHead();
    el("div", "pw-empty", "Loading…", this.cardsEl);
  }

  /**
   * Redraws of the cards wait for the human: while an input method composes a syllable, and, for a
   * card that changed while they type in it, until they leave the field (after the click that took
   * them out has landed).
   */
  private holdForTheHuman(): void {
    const cards = this.cardsEl;
    const later = () => {
      if (this.composing || this.pressing) return;
      if (this.cardsSig !== "" && !this.heldCards) return;
      setTimeout(() => {
        if (!this.composing && !this.pressing && !typingIn()) this.update(undefined, this.error);
      }, 0);
    };
    cards.addEventListener("compositionstart", () => {
      this.composing = true;
    });
    cards.addEventListener("compositionend", () => {
      this.composing = false;
      later();
    });
    cards.addEventListener("pointerdown", () => {
      this.pressing = true;
    });
    const up = () => {
      if (!this.pressing) return;
      this.pressing = false;
      later();
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    cards.addEventListener("focusout", () => later());
  }

  update(snapshot: Snapshot | undefined, error?: string): void {
    if (snapshot) this.snapshot = snapshot;
    this.error = error;
    const now = Date.now();
    this.renderHead();
    const sig = this.signature();
    if (this.composing || this.pressing) {
      // a Korean (or other IME) syllable is being put together, or a click is on its way: a redraw
      // now would break the syllable or swap the button under the pointer
      this.cardsSig = "";
    } else if (sig !== this.cardsSig) {
      this.cardsSig = sig;
      this.renderCards(now);
    } else {
      // ages only
      for (const age of Array.from(this.cardsEl.querySelectorAll<HTMLElement>("[data-since]"))) age.textContent = ago(age.dataset.since, now);
    }
    this.renderAgents(now);
    this.renderBoard(now);
    this.watchSeen();
  }

  /**
   * A pull request on the human's turn that they have not seen is marked red, and counts in the
   * badge, until it has been on screen for a moment in the window they are using. Then it is told
   * as seen and stays as it is, without the mark.
   */
  private watchSeen(): void {
    if (this.seenTimer) clearTimeout(this.seenTimer);
    this.seenTimer = undefined;
    if (!this.backend.prsSeen) return;
    const shown = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return [];
      const view = { h: window.innerHeight || document.documentElement.clientHeight, w: window.innerWidth || document.documentElement.clientWidth };
      return [...this.cardsEl.querySelectorAll<HTMLElement>(".pw-pr.is-unseen")]
        .filter((row) => {
          if (!row.getClientRects().length) return false; // in a folded section
          const r = row.getBoundingClientRect();
          return r.bottom > 0 && r.top < view.h && r.right > 0 && r.left < view.w;
        })
        .map((row) => row.dataset.pr!)
        .filter(Boolean);
    };
    if (!shown().length) return;
    this.seenTimer = setTimeout(() => {
      this.seenTimer = undefined;
      const keys = shown();
      if (keys.length) void this.backend.prsSeen!(keys).then(() => this.host.refresh(), () => undefined);
    }, SEEN_AFTER_MS);
  }

  /** Board, feed, or both side by side, by the window's width and the human's pick. */
  private layout(): void {
    const split = this.root.clientWidth >= SPLIT_WIDTH;
    const changed = split !== this.split;
    this.split = split;
    this.root.classList.toggle("pw-split", split);
    this.root.classList.toggle("pw-view-board", !split && this.mode === "board");
    this.root.classList.toggle("pw-view-feed", !split && this.mode === "feed");
    if (changed) this.renderHead();
  }

  private setView(v: "board" | "feed"): void {
    this.closeChat();
    this.mode = v;
    saveView(v);
    this.layout();
    this.renderHead();
  }

  /** Draw the status row again, for when the host's own controls in it change. */
  redrawHead(): void {
    this.renderHead();
  }

  /** Bring one card into view, opening any folded section it sits in. */
  focusCard(id: string): void {
    this.closeChat();
    if (!this.split && this.mode === "board") this.setView("feed");
    const box = this.cardsEl.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(id)}"]`);
    if (!box) return;
    for (let g = box.closest<HTMLElement>(".pw-fold-group.is-collapsed"); g; g = g.parentElement?.closest<HTMLElement>(".pw-fold-group.is-collapsed") ?? null) {
      g.querySelector<HTMLElement>(":scope > .pw-fold-head")?.click();
    }
    if (box.classList.contains("is-folded")) box.querySelector<HTMLElement>(":scope > .pw-card-head > .pw-card-fold")?.click();
    this.spotlight(box, "center");
  }

  /**
   * Bring what a notification was about into view: `pr:<key>`, `issue:<key>`, `inbox:<key>`, a
   * card as `card:<id>`, or `news` for the recent news. A pull request no longer open shows in the
   * news. False when the window does not show it (the caller then opens its page).
   */
  focusTarget(target: string): boolean {
    if (target.startsWith("card:")) {
      this.focusCard(target.slice(5));
      return true;
    }
    this.closeChat();
    if (!this.split && this.mode === "board") this.setView("feed");
    const item = target.replace(/^(pr|issue|inbox):/, "");
    const box =
      this.cardsEl.querySelector<HTMLElement>(`[data-focus="${CSS.escape(target)}"]`) ??
      (target === "news" ? this.cardsEl.querySelector<HTMLElement>('[data-sec="news"]') : this.cardsEl.querySelector<HTMLElement>(`[data-news="${CSS.escape(item)}"]`));
    if (!box) return false;
    for (let g = box.closest<HTMLElement>(".pw-fold-group.is-collapsed"); g; g = g.parentElement?.closest<HTMLElement>(".pw-fold-group.is-collapsed") ?? null) {
      g.querySelector<HTMLElement>(":scope > .pw-fold-head")?.click();
    }
    // a click above may have drawn the section again
    const again = this.cardsEl.querySelector<HTMLElement>(`[data-focus="${CSS.escape(target)}"]`) ?? (target === "news" ? this.cardsEl.querySelector<HTMLElement>('[data-sec="news"]') : this.cardsEl.querySelector<HTMLElement>(`[data-news="${CSS.escape(item)}"]`)) ?? box;
    this.spotlight(again, "center");
    return true;
  }

  /**
   * Scroll `target` into view and, once it has stopped moving, pulse a ring around it, so the eye
   * finds what the click was about. Starting the pulse at the click would spend it while the page
   * is still moving.
   */
  private spotlight(target: HTMLElement, block: ScrollLogicalPosition, cls = "is-spotlight"): void {
    const win = this.root.ownerDocument.defaultView ?? window;
    const r = target.getBoundingClientRect();
    const inView = r.top >= 0 && r.bottom <= win.innerHeight;
    target.classList.remove(cls);
    const start = () => {
      void target.offsetWidth; // restart the animation when it is still running from a last click
      target.classList.add(cls);
      win.setTimeout(() => target.classList.remove(cls), 2400);
    };
    if (inView) return start();
    target.scrollIntoView({ block, behavior: "smooth" });
    // start once the target has stopped moving: scrollend is not sent everywhere, and a smooth
    // scroll's length depends on the distance and on how busy the window is
    let last = Number.NaN;
    let still = 0;
    const began = Date.now();
    const timer = win.setInterval(() => {
      const box = target.getBoundingClientRect();
      still = Math.abs(box.top - last) < 0.5 ? still + 1 : 0;
      last = box.top;
      const shown = box.bottom > 0 && box.top < win.innerHeight;
      if ((still >= 2 && shown) || Date.now() - began > 2500) {
        win.clearInterval(timer);
        start();
      }
    }, 60);
  }

  // ---------------------------------------------------------------- small parts

  private icon(parent: HTMLElement, name: string, cls = "pw-icon"): HTMLElement {
    const span = el("span", cls, undefined, parent);
    this.host.icon(span, name);
    span.setAttribute("aria-hidden", "true");
    return span;
  }

  /**
   * Show the service's own icon in `slot` (which holds a generic icon until then). The icon is asked
   * for once per site and never blocks drawing: the slot swaps when it arrives.
   */
  private siteSlot(slot: HTMLElement, site: string | undefined): void {
    if (!site || !this.backend.siteIcon) return;
    slot.dataset.site = site;
    const known = this.siteIcons.get(site);
    if (known === undefined) {
      this.siteIcons.set(site, "");
      void this.backend
        .siteIcon(site)
        .catch(() => undefined)
        .then((url) => {
          if (!url) return;
          this.siteIcons.set(site, url);
          for (const s of Array.from(this.root.querySelectorAll<HTMLElement>("[data-site]"))) if (s.dataset.site === site) this.paintSite(s, url);
        });
    } else if (known) this.paintSite(slot, known);
  }

  private paintSite(slot: HTMLElement, url: string): void {
    if (slot.classList.contains("is-site")) return;
    const img = el("img", "pw-site-img");
    img.src = url;
    img.alt = "";
    img.draggable = false;
    slot.classList.add("is-site");
    slot.replaceChildren(img);
    slot.closest(".pw-run-mark")?.classList.add("has-site");
  }

  /** Show sessions by their own name, by the work they claimed, or both; draws again. */
  setRunTitles(mode: RunTitles): void {
    if (mode === this.runTitles) return;
    this.runTitles = mode;
    this.cardsSig = "";
    this.update(undefined, this.error);
  }

  /** What to call a run in one line of text. */
  private nameOf(r: Run): string {
    return runLabelText(r, this.runTitles);
  }

  /** A run's name into `into`, with its claimed work beside it when both are shown. */
  private putName(r: Run, into: HTMLElement): void {
    const l = runLabel(r, this.runTitles);
    if (!l.work) {
      into.textContent = l.main;
      return;
    }
    el("span", "pw-name-main", l.main, into);
    el("span", "pw-name-work", l.work, into);
  }

  /** Forget the icons and draw again, for when the host turns them on or off. */
  resetSiteIcons(): void {
    this.siteIcons.clear();
    this.cardsSig = "";
    this.update(undefined, this.error);
  }

  /** An icon with a number, worded only for the tooltip and screen readers. */
  private badge(parent: HTMLElement, icon: string, n: number, label: string, cls = ""): HTMLElement {
    const b = el("span", `pw-badge ${cls}`.trim(), undefined, parent);
    this.icon(b, icon);
    el("span", "pw-badge-n", String(n), b);
    b.title = label;
    b.setAttribute("aria-label", label);
    return b;
  }

  // ---------------------------------------------------------------- head

  /** A status chip that opens and scrolls to the section it counts. */
  private jumpTo(chip: HTMLElement, selector: string): void {
    chip.classList.add("is-jump");
    chip.setAttribute("role", "button");
    chip.tabIndex = 0;
    const go = () => this.reveal(selector, "start");
    chip.onclick = go;
    chip.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        go();
      }
    };
  }

  /** Open whatever folds hide the element, scroll to it and flash it. */
  private reveal(selector: string, block: ScrollLogicalPosition): void {
    const sec = this.root.querySelector<HTMLElement>(selector);
    if (!sec) return;
    for (let p: HTMLElement | null = sec; p && p !== this.root; p = p.parentElement) {
      if (p.classList.contains("is-collapsed")) p.querySelector<HTMLElement>(":scope > .pw-fold-head, :scope > .pw-agents-head")?.click();
    }
    // a section flashes its head; a single row (a pull request) gets the ring
    this.spotlight(sec, block, sec.classList.contains("pw-pr") ? "is-spotlight" : "is-flash");
  }

  private renderHead(): void {
    const h = this.head;
    h.replaceChildren();
    const s = this.snapshot;
    const open = s?.cards.filter((c) => c.status === "open" && c.kind !== "todo").length ?? 0;
    const todo = s?.cards.filter((c) => c.status === "open" && c.kind === "todo").length ?? 0;
    const working = s?.runs.filter((r) => r.state === "working" || r.state === "waiting").length ?? 0;
    const row = el("div", "pw-status", undefined, h);
    const need = this.badge(row, "inbox", open, open ? `${open} card${open === 1 ? "" : "s"} need${open === 1 ? "s" : ""} you` : "Nothing needs you", open ? "pw-need is-urgent" : "pw-need is-zero");
    need.setAttribute("aria-live", "polite");
    if (open) this.jumpTo(need, '[data-sec^="cards:"]');
    const todoChip = this.badge(row, "list-checks", todo, `${todo} to do: only you can do these, nothing waits on them`, todo ? "pw-chip-todo" : "is-zero");
    if (todo) this.jumpTo(todoChip, '[data-sec^="todo:"]');
    const asks = s?.runs.filter((r) => r.asks).length ?? 0;
    const held = s?.runs.filter((r) => r.asks?.via === "permission").length ?? 0;
    const chat = asks - held;
    const askTip = [chat ? `${chat} session${chat === 1 ? "" : "s"} asked you in chat, without a card` : "", held ? `${held} wait${held === 1 ? "s" : ""} for you to approve a tool call` : ""].filter(Boolean).join("; ");
    if (asks) this.jumpTo(this.badge(row, "message-circle-question", asks, askTip, "pw-asks"), '[data-sec="asks"]');
    const strandedN = (s?.cards.filter((c) => c.status === "answered" && c.unrouted).length ?? 0) + (s?.prs?.filter((p) => p.unrouted && !(p.reviewRequested && !p.mine) && !p.yourTurn).length ?? 0);
    if (strandedN) this.jumpTo(this.badge(row, "life-buoy", strandedN, `${strandedN} with no session to act on ${strandedN === 1 ? "it" : "them"}: pick a lead`, "pw-asks"), '[data-sec="stranded"]');
    const reviews = s?.prs?.filter((p) => p.reviewRequested && !p.mine && !p.yourTurn).length ?? 0;
    const turn = s?.prs?.filter((p) => p.yourTurn).length ?? 0;
    const unseen = s?.prs?.filter((p) => p.yourTurn && !p.seen).length ?? 0;
    const turnTip = `${turn} pull request${turn === 1 ? "" : "s"} waiting for your review or merge${unseen ? `, ${unseen} new` : ""}`;
    if (turn) this.jumpTo(this.badge(row, "git-pull-request", turn, turnTip, unseen ? "pw-asks pw-unseen" : "pw-asks"), '[data-sec="yourturn"]');
    if (reviews) this.jumpTo(this.badge(row, "eye", reviews, `${reviews} pull request${reviews === 1 ? "" : "s"} asking for your review`, "pw-chip-review"), '[data-sec="reviews"]');
    const deploys = s?.deploys?.length ?? 0;
    if (deploys) this.jumpTo(this.badge(row, "rocket", deploys, `${deploys} deployment${deploys === 1 ? "" : "s"} waiting for your approval`, "pw-asks"), '[data-sec="deploys"]');
    const fromPeople = s?.inbox?.length ?? 0;
    if (fromPeople) this.jumpTo(this.badge(row, "bell", fromPeople, `${fromPeople} GitHub notification${fromPeople === 1 ? "" : "s"} from other people`, "pw-chip-review"), '[data-sec="inbox"]');
    const assigned = s?.issues?.filter((i) => !i.aside).length ?? 0;
    if (assigned) this.jumpTo(this.badge(row, "circle-dot", assigned, `${assigned} issue${assigned === 1 ? "" : "s"} assigned to you`, "pw-chip-review"), '[data-sec="assigned"]');
    const stuck = s?.prs?.filter((p) => p.stalled && !(p.reviewRequested && !p.mine) && !p.yourTurn).length ?? 0;
    const prs = (s?.prs?.length ?? 0) - reviews - turn;
    if (prs > 0) this.jumpTo(this.badge(row, "git-pull-request", prs, `${prs} open pull request${prs === 1 ? "" : "s"} waiting on others${stuck ? `, ${stuck} stuck` : ""}`, stuck ? "pw-prs is-stuck" : "pw-prs"), '[data-sec="waiting"]');
    this.jumpTo(this.badge(row, "activity", working, `${working} agent${working === 1 ? "" : "s"} working`, working ? "pw-chip-agents" : "is-zero"), ".pw-agents");
    if (!this.split) {
      // one button: it shows where it goes
      const toBoard = this.mode === "feed";
      const label = toBoard ? "Show the board: every project at a glance" : "Show the feed: the cards to answer, and the agents' chart";
      const v = el("button", "pw-icon-btn clickable-icon pw-view-btn", undefined, row);
      this.host.icon(v, toBoard ? "layout-grid" : "list");
      v.title = label;
      v.setAttribute("aria-label", label);
      v.onclick = () => this.setView(toBoard ? "board" : "feed");
    }
    const btn = el("button", "pw-icon-btn clickable-icon", undefined, row);
    btn.setAttribute("aria-label", "Refresh");
    btn.title = "Refresh";
    this.host.icon(btn, "refresh-cw");
    btn.onclick = () => {
      if (!this.host.reload) return this.host.refresh();
      if (btn.classList.contains("is-busy")) return;
      btn.classList.add("is-busy");
      btn.title = "Reading GitHub…";
      void this.host
        .reload()
        .catch((err) => this.host.notice(err instanceof Error ? err.message : String(err)))
        .finally(() => {
          btn.classList.remove("is-busy");
          btn.title = "Refresh";
        });
    };
    this.host.decorateHead?.(row);
    const g = s?.github;
    if (g?.enabled && g.failing) {
      // pull request news stops for every agent until some reader gets through again
      const since = g.fetchedAt ? `since ${new Date(g.fetchedAt).toLocaleString()}` : "yet";
      if (g.unreachable) {
        // offline or asleep: nothing to fix in parawatch, and it recovers on its own
        const e = el("div", "pw-error is-offline", undefined, h);
        el("div", "pw-error-title", "GitHub could not be reached", e);
        el("div", "pw-error-text", `No pull request news ${since}. ${g.error ?? "The network did not answer"}.`, e);
        el("div", "pw-error-hint", "Check this machine's network. GitHub is read again on its own once it answers.", e);
      } else {
        const e = el("div", "pw-error", undefined, h);
        el("div", "pw-error-title", "GitHub is not being read", e);
        el("div", "pw-error-text", `No pull request news ${since}. ${g.failedBy ? `${g.failedBy[0]!.toUpperCase()}${g.failedBy.slice(1)}` : "A reader"} failed: ${g.error ?? "unknown error"}.`, e);
        el("div", "pw-error-hint", "Run parawatch doctor in a terminal. If gh is installed somewhere unusual, set github.cli in config.json.", e);
      }
    }
    if (this.error) {
      const e = el("div", "pw-error", undefined, h);
      el("div", "pw-error-title", "parawatch did not answer", e);
      el("div", "pw-error-text", this.error, e);
      el("div", "pw-error-hint", "Check that the parawatch CLI is installed, or set its path in the plugin settings.", e);
    }
  }

  // ---------------------------------------------------------------- cards

  private signature(): string {
    const cards = this.snapshot?.cards ?? [];
    const s = this.snapshot;
    const asks = (s?.runs ?? []).filter((r) => r.asks).map((r) => [r.id, this.nameOf(r), r.asks!.text]);
    const prs = (s?.prs ?? []).map((p) => [p.key, p.waitingOn, p.since, p.stalled, p.sessionTitle, p.title, p.lead, p.unrouted, p.yourTurn, p.ignored, p.seen]);
    const ls = (s?.listeners ?? []).map((l) => [l.pid, l.project, l.card]);
    const issues = (s?.issues ?? []).map((i) => [i.key, i.title, i.aside, i.assignedAt, i.lastOther?.at, i.project]);
    const inbox = (s?.inbox ?? []).map((t) => [t.key, t.at, t.by]);
    const deploys = (s?.deploys ?? []).map((d) => [d.key, d.title, d.environments, d.asking?.at, d.error]);
    const news = (s?.news ?? []).slice(0, NEWS_SHOWN).map((n) => [n.key, n.change, n.at, n.sessionTitle]);
    // the lead help lists the project's sessions
    const leaders = this.helpOpen.size ? (s?.runs ?? []).filter((r) => r.kind === "session").map((r) => [r.id, this.nameOf(r), r.state, r.project]) : [];
    return JSON.stringify([cards.map((c) => [c.id, c.status, c.kind, c.title, c.since, c.from, c.session, c.answers.length, c.comments.length, c.closedAt, c.lead, c.unrouted, c.missing, c.away]), asks, prs, ls, [...this.busy], [...this.reopened], [...this.helpOpen], leaders, issues, this.showAside, inbox, news, deploys, [...this.deployConfirm], [...this.deploySending]]);
  }

  private renderCards(now: number): void {
    // drawn detached, then laid onto the column so what did not change keeps its element
    const root = document.createElement("div");
    // a field that had to be drawn anew gets the focus and the caret back
    const active = document.activeElement as HTMLTextAreaElement | null;
    const focusId = active?.dataset?.card;
    const caret = focusId ? [active!.selectionStart, active!.selectionEnd] : undefined;

    this.mediaSize.disconnect();
    const cards = this.snapshot?.cards ?? [];
    const open = cards
      .filter((c) => c.status === "open")
      .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || cardStart(a).localeCompare(cardStart(b)));
    // answered, but no session gets it: no owner left and no lead in the project
    const stranded = cards.filter((c) => c.status === "answered" && c.unrouted);
    const answered = cards.filter((c) => c.status === "answered" && !c.unrouted);
    const closed = cards.filter((c) => c.status === "closed");

    const othersAsk = (this.snapshot?.runs ?? []).some((r) => r.asks) || (this.snapshot?.prs ?? []).some((p) => (p.reviewRequested && !p.mine) || p.unrouted) || cards.some((c) => c.status === "answered" && c.unrouted);
    if (!open.length && !othersAsk) {
      const empty = el("div", "pw-all-clear", undefined, root);
      if (this.snapshot) {
        const t = el("span", "pw-tile pw-tile-lg pw-tone-clear", undefined, empty);
        this.host.icon(t, "circle-check");
        empty.title = "Nothing needs you";
        empty.setAttribute("role", "img");
        empty.setAttribute("aria-label", "Nothing needs you");
      } else el("span", "pw-empty", "Loading…", empty);
    }
    // one light section per project, the project with the oldest card first
    const byProject = new Map<string, Card[]>();
    for (const c of open) {
      if (!byProject.has(c.project)) byProject.set(c.project, []);
      byProject.get(c.project)!.push(c);
    }
    for (const [project, list] of byProject) {
      const now_ = list.filter((c) => c.kind !== "todo");
      const later = list.filter((c) => c.kind === "todo");
      const body = this.foldGroup(root, `cards:${project}`, project, false, { tile: "folder", tone: "project", label: `${project}: cards that need you` }, (head) => {
        for (const k of KIND_ORDER) {
          const n = list.filter((c) => c.kind === k).length;
          if (n) this.badge(head, KIND_ICON[k], n, `${n} ${KIND_LABEL[k].toLowerCase()}`, `pw-kind-${k}`);
        }
      });
      for (const c of now_) body.appendChild(this.card(c, now));
      if (later.length) {
        // nothing waits on these, so they start folded under a quiet line
        const todo = this.foldGroup(body, `todo:${project}`, "", true, {
          tile: KIND_ICON.todo,
          tone: "todo",
          count: later.length,
          label: `To do: ${later.length} thing${later.length === 1 ? "" : "s"} only you can do, nothing waits on them`,
        });
        todo.parentElement!.classList.add("pw-todo-group", "pw-nested");
        for (const c of later) todo.appendChild(this.card(c, now));
      }
    }

    // a session that ended its turn with a question in chat, read from its log
    const asking = (this.snapshot?.runs ?? []).filter((r) => r.asks);
    if (asking.length) {
      const body = this.foldGroup(root, "asks", "", false, {
        tile: "message-circle-question",
        tone: "asks",
        count: asking.length,
        label: asking.some((r) => r.asks!.via === "permission")
          ? `Asked in chat or held by a permission prompt: ${asking.length} session${asking.length === 1 ? "" : "s"} wait${asking.length === 1 ? "s" : ""} for you outside a card`
          : `Asked in chat: ${asking.length} session${asking.length === 1 ? "" : "s"} ended a turn with a question, without a card`,
      });
      for (const r of asking) body.appendChild(this.askRow(r, now));
    }

    const prs = this.snapshot?.prs ?? [];
    const reviews = prs.filter((p) => p.reviewRequested && !p.mine && !p.yourTurn);
    const yourTurn = prs.filter((p) => p.yourTurn);
    const strandedPrs = prs.filter((p) => p.unrouted && !(p.reviewRequested && !p.mine) && !p.yourTurn);
    const waiting = prs.filter((p) => !(p.reviewRequested && !p.mine) && !p.unrouted && !p.yourTurn);
    const inbox = this.snapshot?.inbox ?? [];
    const deploys = this.snapshot?.deploys ?? [];
    if (yourTurn.length) {
      // an agent's pull request ready for the human: merging or reviewing it on GitHub clears it
      const unseen = yourTurn.filter((p) => !p.seen).length;
      const body = this.foldGroup(
        root,
        "yourturn",
        "",
        false,
        {
          tile: "git-pull-request",
          tone: "asks",
          count: yourTurn.length,
          label: `Your turn: ${yourTurn.length} pull request${yourTurn.length === 1 ? "" : "s"} waiting for your review or merge${unseen ? `, ${unseen} new` : ""}`,
        },
        unseen ? (head) => (el("span", "pw-unseen-n", String(unseen), head).title = `${unseen} you have not seen yet`) : undefined,
      );
      for (const p of yourTurn) body.appendChild(this.prRow(p, now));
    }
    if (deploys.length) {
      const body = this.foldGroup(root, "deploys", "", false, {
        tile: "rocket",
        tone: "asks",
        count: deploys.length,
        label: `Deploys to approve: ${deploys.length} waiting for you`,
      });
      for (const d of deploys) body.appendChild(this.deployRow(d, now));
    }
    if (inbox.length) {
      const body = this.foldGroup(root, "inbox", "", false, {
        tile: "bell",
        tone: "review",
        count: inbox.length,
        label: `From people: ${inbox.length} GitHub notification${inbox.length === 1 ? "" : "s"} someone else sent you`,
      });
      for (const t of inbox) body.appendChild(this.inboxRow(t, now));
    }
    if (reviews.length) {
      const body = this.foldGroup(root, "reviews", "", false, {
        tile: "eye",
        tone: "review",
        count: reviews.length,
        label: `Reviews for you: ${reviews.length} pull request${reviews.length === 1 ? "" : "s"} asking for your review`,
      });
      for (const p of reviews) body.appendChild(this.prRow(p, now));
    }
    const issues = this.snapshot?.issues ?? [];
    const assigned = issues.filter((i) => !i.aside);
    const aside = issues.filter((i) => i.aside);
    if (assigned.length || aside.length) {
      const body = this.foldGroup(root, "assigned", "", !assigned.length, {
        tile: "circle-dot",
        tone: "review",
        count: assigned.length,
        label: assigned.length
          ? `Assigned to you: ${assigned.length} issue${assigned.length === 1 ? "" : "s"}${aside.length ? `, ${aside.length} set aside` : ""}`
          : `Assigned to you: ${aside.length} set aside`,
      });
      for (const i of assigned) body.appendChild(this.issueRow(i, now));
      if (aside.length) {
        const more = el("button", "pw-issue-more", this.showAside ? `Hide ${aside.length} set aside` : `${aside.length} set aside`, body);
        more.onclick = () => {
          this.showAside = !this.showAside;
          this.cardsSig = "";
          this.update(undefined, this.error);
        };
        if (this.showAside) for (const i of aside) body.appendChild(this.issueRow(i, now));
      }
    }
    if (stranded.length || strandedPrs.length) {
      const n = stranded.length + strandedPrs.length;
      const projects = [...new Set([...stranded.map((c) => c.project), ...strandedPrs.map((p) => p.project!)])];
      const body = this.foldGroup(root, "stranded", "", false, {
        tile: "life-buoy",
        tone: "asks",
        count: n,
        label: `No session gets these: ${n} answer${n === 1 ? "" : "s"} or pull request${n === 1 ? "" : "s"} with no session left to act on ${n === 1 ? "it" : "them"}, and no lead in the project`,
      }, (head) => this.helpButton(head, "stranded"));
      body.parentElement!.classList.add("pw-stranded-group");
      if (this.helpOpen.has("stranded")) for (const p of projects) this.leadHelp(p, body);
      for (const c of stranded) body.appendChild(this.pastCard(c, now));
      for (const p of strandedPrs) body.appendChild(this.prRow(p, now));
    }
    // below this line nothing waits on the human: pull requests with others, answers with the agents
    if (waiting.length || answered.length) {
      const split = el("div", "pw-turn-split", undefined, root);
      const t = el("span", "pw-turn-mark", undefined, split);
      this.host.icon(t, "hourglass");
      split.title = "Below: waiting on others. Pull requests with reviewers or CI, and answers the agents have not picked up yet";
      split.setAttribute("role", "separator");
      split.setAttribute("aria-label", "Waiting on others");
    }
    if (waiting.length) {
      const stuck = waiting.filter((p) => p.stalled).length;
      const body = this.foldGroup(root, "waiting", "", false, {
        tile: "git-pull-request",
        tone: "wait",
        count: waiting.length,
        label: `Waiting on others: ${waiting.length} open pull request${waiting.length === 1 ? "" : "s"}${stuck ? `, ${stuck} stuck` : ""}`,
      }, (head) => {
        if (stuck) this.badge(head, "clock", stuck, `${stuck} stuck: no change for a long time`, "is-stuck");
      });
      for (const p of waiting) body.appendChild(this.prRow(p, now));
    }

    if (answered.length) {
      const body = this.foldGroup(root, "answered", "", false, {
        tile: "bot",
        tone: "wait",
        count: answered.length,
        label: `Answered: ${answered.length} card${answered.length === 1 ? "" : "s"} you answered, waiting for the agent to pick up`,
      });
      body.parentElement!.classList.add("pw-answered-group");
      for (const c of answered) body.appendChild(this.pastCard(c, now));
    }

    const news = (this.snapshot?.news ?? []).slice(0, NEWS_SHOWN);
    if (news.length) {
      // what happened on pull requests and issues today, so a merged one can still be found; starts folded
      const body = this.foldGroup(root, "news", "", true, {
        tile: "activity",
        tone: "closed",
        count: news.length,
        label: `Recent: ${news.length} change${news.length === 1 ? "" : "s"} on pull requests and issues in the last day`,
      });
      const first = new Set<string>();
      for (const n of news) {
        const row = this.newsRow(n, now);
        if (!first.has(n.key)) {
          first.add(n.key);
          row.dataset.news = n.key;
        }
        body.appendChild(row);
      }
    }

    if (closed.length) {
      // done with, kept so their builds, videos and pictures can be opened again; starts folded
      const body = this.foldGroup(root, "closed", "", true, {
        tile: "archive",
        tone: "closed",
        count: closed.length,
        label: `Closed: ${closed.length} card${closed.length === 1 ? "" : "s"}, newest first, kept so their files can be opened again`,
      });
      body.parentElement!.classList.add("pw-closed-group");
      for (const c of closed) body.appendChild(this.pastCard(c, now));
    }

    this.heldCards = reconcile(this.cardsEl, root);
    // a card left alone while the human types in it is drawn again on the next update
    if (this.heldCards) this.cardsSig = "";
    this.mediaSize.disconnect();
    for (const row of Array.from(this.cardsEl.querySelectorAll<HTMLElement>(".pw-media"))) this.mediaSize.observe(row);
    for (const age of Array.from(this.cardsEl.querySelectorAll<HTMLElement>("[data-since]"))) age.textContent = ago(age.dataset.since, now);

    if (focusId && document.activeElement !== active) {
      const t = this.cardsEl.querySelector<HTMLTextAreaElement>(`textarea[data-card="${focusId}"]`);
      if (t) {
        t.focus();
        if (caret) t.setSelectionRange(caret[0] ?? 0, caret[1] ?? 0);
      }
    }
  }

  /** A light, collapsible section; returns the element to put its rows in. */
  private foldGroup(
    parent: HTMLElement,
    key: string,
    name: string,
    startCollapsed = false,
    look?: { tile: string; tone: string; count?: number; label?: string },
    decorate?: (head: HTMLElement) => void,
  ): HTMLElement {
    const box = el("div", "pw-fold-group", undefined, parent);
    box.dataset.sec = key;
    const head = el("div", "pw-fold-head", undefined, box);
    head.setAttribute("role", "button");
    head.tabIndex = 0;
    const chevron = el("span", "pw-chevron", undefined, head);
    this.host.icon(chevron, "chevron-down");
    if (look) {
      // a section is a colored tile and a count; what it is goes in the tooltip
      box.classList.add("pw-sec", `pw-sec-${look.tone}`);
      const tile = el("span", `pw-tile pw-tone-${look.tone}`, undefined, head);
      this.host.icon(tile, look.tile);
      if (look.label) {
        head.title = look.label;
        head.setAttribute("aria-label", look.label);
      }
    }
    if (name) el("span", "pw-fold-name", name, head);
    if (look?.count !== undefined) el("span", "pw-sec-n", String(look.count), head);
    if (decorate) decorate(el("span", "pw-fold-badges", undefined, head));
    const body = el("div", "pw-fold-body", undefined, box);
    // a group that starts collapsed remembers being opened instead of being closed
    const stored = startCollapsed ? `open:${key}` : key;
    this.foldable(box, head, stored, startCollapsed);
    return body;
  }

  /**
   * Make `head` open and shut `box`, remembering the choice under `stored`. A redraw may move a new
   * head into the section already on screen (`reconcile`), so a click folds the section the head is
   * in by then, not the detached copy it was drawn in.
   */
  private foldable(box: HTMLElement, head: HTMLElement, stored: string, startCollapsed = false): void {
    const isShut = () => (startCollapsed ? !this.collapsed.has(stored) : this.collapsed.has(stored));
    const apply = () => {
      const shut = isShut();
      (head.parentElement ?? box).classList.toggle("is-collapsed", shut);
      head.setAttribute("aria-expanded", String(!shut));
    };
    const toggle = () => {
      if (this.collapsed.has(stored)) this.collapsed.delete(stored);
      else this.collapsed.add(stored);
      saveCollapsed(this.collapsed);
      apply();
    };
    head.onclick = (e) => {
      if ((e.target as HTMLElement).closest("button, a")) return;
      toggle();
    };
    head.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    };
    apply();
  }

  /** `grouped`: the card sits under its project's section, so the head shows only the task. */
  private cardHead(c: Card, box: HTMLElement, now: number, grouped = false): void {
    const head = el("div", "pw-card-head", undefined, box);
    const kind = this.icon(head, KIND_ICON[c.kind], `pw-kind pw-kind-${c.kind}`);
    kind.removeAttribute("aria-hidden");
    kind.setAttribute("role", "img");
    kind.setAttribute("aria-label", KIND_LABEL[c.kind]);
    kind.title = KIND_LABEL[c.kind];
    const where = grouped ? (c.task ?? "") : c.project + (c.task ? ` / ${c.task}` : "");
    if (where) el("span", "pw-card-project", where, head);
    this.fromLine(c, head);
    const start = cardStart(c);
    const opened = `Card ${c.id}, opened ${new Date(c.openedAt).toLocaleString()}`;
    const meta = el("span", "pw-meta pw-card-age", undefined, head);
    this.icon(meta, "clock");
    let age: HTMLElement;
    if (start !== c.openedAt) {
      // moved from somewhere else: show when it first came up, not when the card was made
      age = el("span", undefined, shortDate(start), meta);
      meta.title = `First came up ${new Date(start).toLocaleDateString()}\n${opened}`;
    } else if (now - Date.parse(start) > 2 * DAY) {
      age = el("span", undefined, shortDate(start), meta);
      meta.title = opened;
    } else {
      age = el("span", undefined, ago(start, now), meta);
      age.dataset.since = start;
      meta.title = opened;
    }
    this.cardId(c, head);
  }

  /**
   * The card's id, as agents name it in chat ("mac-c58"): short for a card from this machine,
   * whole for one from another. A click copies the whole id.
   */
  private cardId(c: Card, head: HTMLElement): void {
    const b = el("button", "pw-card-id", this.shortId(c.id), head);
    b.title = `Card ${c.id}. Click to copy the id`;
    b.setAttribute("aria-label", `Copy card id ${c.id}`);
    b.onclick = (e) => {
      e.stopPropagation();
      void navigator.clipboard.writeText(c.id).then(
        () => this.host.notice(`Copied ${c.id}`),
        () => this.host.notice(`Could not copy ${c.id}`),
      );
    };
  }

  /** What a card's `#12` and `repo#12` resolve against. */
  private refContext(c: Card): RefContext {
    const s = this.snapshot;
    const known = [...(s?.prs ?? []), ...(s?.issues ?? [])].map((x) => ({ key: x.key, url: x.url, title: x.title }));
    return { repo: c.repo, repos: s?.repos, known };
  }

  /** Plain text into `target`, with issue and pull request numbers as links that open in the browser. */
  private refText<T extends HTMLElement>(target: T, text: string, c: Card): T {
    for (const p of refPieces(text, this.refContext(c))) {
      if (typeof p === "string") {
        target.append(p);
        continue;
      }
      const a = el("a", "pw-ref", p.text, target);
      a.href = p.url;
      a.title = p.title ? `${p.title}\n${p.url}` : p.url;
      a.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.backend.open(p.url);
      };
      // Enter on the link opens it, not the card fold around it
      a.onkeydown = (e) => {
        if (e.key === "Enter") e.stopPropagation();
      };
    }
    return target;
  }

  private card(c: Card, now: number): HTMLElement {
    const box = el("div", `pw-card pw-card-${c.kind}`);
    box.dataset.cardId = c.id;
    const busy = this.busy.has(c.id);
    if (busy) box.classList.add("is-busy");
    this.cardHead(c, box, now, true);
    const title = this.refText(el("div", "pw-card-title", undefined, box), c.title, c);
    if (c.unrouted && c.kind !== "todo") {
      const line = el("div", "pw-delivery pw-no-session", "No session gets your answer yet: the one that asked has ended, or none did, and there is no lead. ", box);
      this.helpButton(line, c.id);
      if (this.helpOpen.has(c.id)) this.leadHelp(c.project, box);
    }
    this.cardDetail(c, box);
    this.reply(c, box, busy);
    // everything under the title folds away, so a card the human cannot answer yet keeps one line
    const main = el("div", "pw-card-main");
    while (title.nextSibling) main.appendChild(title.nextSibling);
    box.appendChild(main);
    this.cardDismiss(c, box);
    this.cardFold(c, box, title);
    return box;
  }

  /** A small Help button that opens or shuts the help on picking a lead, under `key`. */
  private helpButton(parent: HTMLElement, key: string): void {
    const b = el("button", "pw-help-btn", undefined, parent);
    this.icon(b, "circle-help");
    el("span", undefined, "Help", b);
    b.title = "Who gets this, and how to pick a lead";
    b.setAttribute("aria-expanded", String(this.helpOpen.has(key)));
    b.onclick = (e) => {
      e.stopPropagation();
      if (this.helpOpen.has(key)) this.helpOpen.delete(key);
      else this.helpOpen.add(key);
      this.cardsSig = "";
      this.update(undefined, this.error);
    };
  }

  /** The project's sessions that can lead it: running ones, most recently active first. */
  private sessionsIn(project: string): Run[] {
    return (this.snapshot?.runs ?? [])
      .filter((r) => r.kind === "session" && r.project === project && !r.done && r.state !== "done" && r.state !== "failed")
      .sort((a, b) => (b.lastActivity ?? "").localeCompare(a.lastActivity ?? ""));
  }

  /** What no session gets goes to the project's lead: pick one of its sessions. */
  private leadHelp(project: string, parent: HTMLElement): HTMLElement {
    const box = el("div", "pw-lead-help", undefined, parent);
    el(
      "div",
      "pw-lead-help-text",
      `In ${project}, no session gets these: the session that asked has ended, or none did, and ${project} has no lead. Pick a session to lead ${project}. It is handed what is waiting now, and gets anything left without a session from then on.`,
      box,
    );
    const list = this.sessionsIn(project);
    if (!list.length) {
      el("div", "pw-meta", `No session is working on ${project} now. In the session that should look after it, run: parawatch claim -p ${project} --role lead`, box);
      return box;
    }
    for (const r of list) {
      const row = el("div", "pw-lead-row", undefined, box);
      this.icon(row, "bot");
      el("span", "pw-lead-name", this.nameOf(r) || this.shortId(r.id), row);
      el("span", "pw-meta", ` · ${STATE_LABEL[r.state]}${r.device ? ` on ${r.device}` : ""}`, row);
      const b = el("button", "pw-lead-pick", "Make lead", row);
      b.title = `Make this session lead ${project}`;
      b.onclick = (e) => {
        e.stopPropagation();
        if (!this.backend.lead) {
          this.host.notice(`Pick a lead from the command line: parawatch lead ${project} ${r.id.slice(0, 8)}`);
          return;
        }
        b.disabled = true;
        void this.backend
          .lead(project, r.id)
          .then(() => {
            this.helpOpen.clear();
            this.host.notice(`${this.nameOf(r) || this.shortId(r.id)} leads ${project} now`);
          })
          .catch((err) => {
            b.disabled = false;
            this.host.notice(`Could not pick a lead: ${err instanceof Error ? err.message : String(err)}`);
          });
      };
    }
    return box;
  }

  /**
   * Dismiss: close the card without answering it. It sits in the head next to the fold button and
   * shows while the card is hovered. The first click arms it (it turns red and says Dismiss), a
   * second one within a few seconds dismisses, so a stray click does not wake the agent.
   */
  private cardDismiss(c: Card, box: HTMLElement): void {
    const head = box.querySelector<HTMLElement>(":scope > .pw-card-head");
    if (!head) return;
    const b = el("button", "pw-card-dismiss clickable-icon", undefined, head);
    this.host.icon(b, "x");
    el("span", "pw-card-dismiss-label", "Dismiss", b);
    const idle = "Dismiss: close without answering. The agent that asked is told";
    b.title = idle;
    b.setAttribute("aria-label", idle);
    let armed: number | undefined;
    b.onclick = (e) => {
      e.stopPropagation();
      if (armed === undefined) {
        b.classList.add("is-armed");
        b.title = "Click again to dismiss";
        armed = window.setTimeout(() => {
          armed = undefined;
          b.classList.remove("is-armed");
          b.title = idle;
        }, 3000);
        return;
      }
      window.clearTimeout(armed);
      armed = undefined;
      this.busy.add(c.id);
      void this.backend
        .dismiss(c.id)
        .then(() => this.host.refresh())
        .catch((err) => this.host.notice(`Could not dismiss ${c.id}: ${err instanceof Error ? err.message : String(err)}`))
        .finally(() => this.busy.delete(c.id));
    };
  }

  /** A card folds to its head and title; the choice is kept per card. */
  private cardFold(c: Card, box: HTMLElement, title: HTMLElement): void {
    const key = `card:${c.id}`;
    const head = box.querySelector<HTMLElement>(":scope > .pw-card-head");
    if (!head) return;
    const b = el("button", "pw-card-fold clickable-icon", undefined, head);
    const chevron = el("span", "pw-chevron", undefined, b);
    this.host.icon(chevron, "chevron-down");
    const apply = () => {
      const folded = this.collapsed.has(key);
      box.classList.toggle("is-folded", folded);
      b.title = folded ? "Show the card" : "Fold the card to its title";
      b.setAttribute("aria-label", b.title);
      b.setAttribute("aria-expanded", String(!folded));
    };
    const toggle = () => {
      if (this.collapsed.has(key)) this.collapsed.delete(key);
      else this.collapsed.add(key);
      saveCollapsed(this.collapsed);
      apply();
    };
    b.onclick = (e) => {
      e.stopPropagation();
      toggle();
    };
    title.onclick = () => {
      if (box.classList.contains("is-folded")) toggle();
    };
    apply();
  }

  /** What the card says and carries: body, what to look at, things to open, media, comments. */
  private cardDetail(c: Card, box: HTMLElement): void {
    if (c.body) this.host.renderMarkdown(linkRefs(splitInlineList(c.body), this.refContext(c)), el("div", "pw-card-body markdown-rendered", undefined, box));
    if (c.action) this.actionLine(c, box);
    if (c.preview) this.previewBlock(c, box);
    if (c.look) {
      const look = el("div", "pw-look", undefined, box);
      this.icon(look, "eye").title = "Look at";
      this.host.renderMarkdown(linkRefs(splitInlineList(c.look), this.refContext(c)), el("div", "pw-look-text markdown-rendered", undefined, look));
    }
    const refs = el("div", "pw-refs", undefined, box);
    const away = new Set(c.missing ?? []);
    if (c.previewFile) refs.appendChild(this.fileLink(c.previewFile, "file", "Open the file the preview came from"));
    for (const target of c.open ?? []) {
      if (away.has(target)) {
        refs.appendChild(this.missingLink(target, c));
        continue;
      }
      const b = el("button", "pw-ref", undefined, refs);
      this.icon(b, "external-link", "pw-btn-icon");
      el("span", undefined, basename(target), b);
      b.title = `Open ${target}`;
      b.onclick = () => this.backend.open(target);
      this.withMenu(b, target);
    }
    const media = (c.attach ?? []).filter((f) => IMAGE.test(f) || VIDEO.test(f));
    for (const f of (c.attach ?? []).filter((x) => !media.includes(x))) refs.appendChild(away.has(f) ? this.missingLink(f, c) : this.fileLink(f));
    for (const f of media.filter((x) => away.has(x))) refs.appendChild(this.missingLink(f, c));
    if (!refs.childElementCount) refs.remove();
    const here = media.filter((x) => !away.has(x));
    if (here.length) this.media(here, el("div", "pw-media", undefined, box), c);
    // what the human wrote without choosing reads as part of the conversation on a card still open
    const said = c.status === "open" ? c.answers.filter((a) => a.by === "human" && a.choice === undefined && a.comment).map((a) => ({ seq: a.seq, by: "human", text: a.comment! })) : [];
    const thread = [...c.comments, ...said].sort((a, b) => a.seq - b.seq);
    if (thread.length) {
      const log = el("div", "pw-comments", undefined, box);
      for (const m of thread) {
        const human = m.by === "human";
        const line = el("div", `pw-comment pw-by-${human ? "human" : "agent"}`, undefined, log);
        this.icon(line, human ? "user" : "bot").title = human ? "You" : "Agent";
        this.refText(el("span", undefined, undefined, line), m.text, c);
      }
    }
  }

  /** The first line of the action next to the play icon; the whole text under a disclosure. */
  private actionLine(c: Card, box: HTMLElement): void {
    const act = el("div", "pw-action", undefined, box);
    this.icon(act, "play").title = "Runs if you say yes";
    const action = c.action ?? "";
    const first = action.split("\n")[0] ?? "";
    const short = first.length > ACTION_CHARS ? first.slice(0, ACTION_CHARS).trimEnd() + "…" : first;
    const more = short !== action;
    const main = el("div", "pw-action-main", undefined, act);
    const row = el("div", "pw-action-row", undefined, main);
    el("code", "pw-action-text", short, row);
    if (c.changedAt) el("span", "pw-meta pw-changed", `changed ${clock(c.changedAt)}`, row).title = `The approval text was changed at ${new Date(c.changedAt).toLocaleString()}`;
    if (!more) return;
    const key = `action:${c.id}`;
    const d = el("details", "pw-action-more", undefined, main);
    d.open = this.unfolded.has(key);
    d.addEventListener("toggle", () => {
      if (d.open) this.unfolded.add(key);
      else this.unfolded.delete(key);
    });
    el("summary", undefined, "details", d);
    el("code", "pw-action-full", action, d);
  }

  /** The preview text, folded to a few lines; Markdown files are rendered without their frontmatter. */
  private previewBlock(c: Card, box: HTMLElement): void {
    const text = c.preview ?? "";
    const markdown = /\.(md|markdown)$/i.test(c.previewFile ?? "") || /^---\r?\n/.test(text);
    const shown = markdown ? stripFrontmatter(text) : text;
    const long = shown.split("\n").length > PREVIEW_LINES;
    const key = `preview:${c.id}`;
    const wrap = el("div", "pw-preview-wrap", undefined, box);
    const view = el(markdown ? "div" : "pre", `pw-preview${markdown ? " markdown-rendered" : ""}`, undefined, wrap);
    if (markdown) this.host.renderMarkdown(shown, view);
    else view.textContent = shown;
    if (!long) return;
    const toggle = el("button", "pw-preview-toggle", undefined, wrap);
    const apply = () => {
      const open = this.unfolded.has(key);
      view.classList.toggle("is-collapsed", !open);
      toggle.textContent = open ? "Show less" : "Show all";
    };
    toggle.onclick = () => {
      if (this.unfolded.has(key)) this.unfolded.delete(key);
      else this.unfolded.add(key);
      apply();
    };
    apply();
  }

  /** Who asked, with a link that opens their session and puts a line about the card on the clipboard. */
  /** The machine a card came from, when it is not this one (shared logs only). */
  private elsewhere(c: { dev?: string }): string | undefined {
    const me = this.snapshot?.devices?.me;
    return me && c.dev && c.dev !== me ? c.dev : undefined;
  }

  private fromLine(c: Card, head: HTMLElement): void {
    const away = this.elsewhere(c);
    if (!c.from && !c.session && !away) return;
    const who = c.from ?? (c.session ? `session ${c.session.slice(0, 8)}` : "");
    const run = c.session ? this.snapshot?.runs?.find((r) => r.id === c.session) : undefined;
    // a session on another machine opens from here only through its Remote Control link
    const opens = !!c.session && (!away || (!!run && this.canOpen(run)));
    const row = el(opens ? "a" : "span", "pw-meta pw-from", undefined, head);
    const mark = this.icon(row, away ? "monitor" : "bot");
    if (run && !away) this.siteSlot(mark, siteForRun(run));
    const name = [who, away ? `on ${away}` : ""].filter(Boolean).join(" ");
    // the name gives way first when the head is narrow; the whole of it is in the tooltip
    el("span", "pw-from-name", name, row).title = name;
    if (away) row.title = `Asked on ${away}`;
    if (!opens) return;
    const link = row as HTMLAnchorElement;
    link.href = "#";
    link.title = away
      ? `Asked on ${away}. Open this session through Remote Control and copy a line about ${c.id} to paste there`
      : `Open this session in Claude and copy a line about ${c.id} to paste there`;
    link.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.backend
        .goto(c.id)
        .then(() => this.host.notice(`Opened ${who}. A line about ${c.id} is on your clipboard; paste it to talk about this card.`))
        .catch((err) => this.host.notice(err instanceof Error ? err.message : String(err)));
    };
  }

  private reply(c: Card, box: HTMLElement, busy: boolean): void {
    const draft = this.drafts.get(c.id) ?? { note: "", attach: [] };
    this.drafts.set(c.id, draft);
    const send = (r: Reply) => void this.send(c, r);
    const wrap = el("div", "pw-reply", undefined, box);
    const buttons: HTMLButtonElement[] = [];

    if (c.kind === "decide" && c.options?.length) {
      const opts = el("div", "pw-options", undefined, wrap);
      c.options.forEach((o, i) => {
        const n = i + 1;
        const rec = c.recommend === n;
        const b = el("button", rec ? "pw-option is-recommended" : "pw-option", undefined, opts);
        el("span", "pw-option-n", String(n), b);
        el("span", "pw-option-text", o, b);
        if (rec) {
          this.icon(b, "check", "pw-option-rec");
          b.title = "Recommended";
        }
        b.onclick = () => send({ choice: n });
        b.onmouseenter = b.onfocus = () => this.lightChoice(box, n);
        b.onmouseleave = b.onblur = () => this.lightChoice(box, undefined);
        if (c.media?.options?.includes(n)) b.classList.add("has-media");
        buttons.push(b);
      });
    }

    const line = el("div", "pw-reply-line", undefined, wrap);
    const note = el("textarea", "pw-note", undefined, line);
    note.dataset.card = c.id;
    note.rows = 1;
    note.placeholder = c.kind === "decide" ? (c.options?.length ? "Note" : "Answer") : c.kind === "try" ? "What did you see?" : "Note";
    note.title = "Paste or drop an image to attach. ⌘↩ sends.";
    note.value = draft.note;
    let primary: HTMLButtonElement | undefined;
    if (c.kind === "try" || c.kind === "block" || c.kind === "todo") {
      const label = c.kind === "try" ? "Looks good" : "Done";
      primary = el("button", "pw-round pw-done", undefined, line);
      this.icon(primary, "check");
      primary.title = label;
      primary.setAttribute("aria-label", label);
      primary.dataset.say = label;
    }
    const sendNote = el("button", "pw-round pw-send", undefined, line);
    this.icon(sendNote, "arrow-up");
    sendNote.title = "Send note (⌘↩)";
    sendNote.setAttribute("aria-label", "Send note");
    const chips = el("div", "pw-chips", undefined, wrap);
    buttons.push(sendNote);
    if (primary) {
      buttons.push(primary);
      primary.onclick = () => send({ comment: draft.note.trim() || primary!.dataset.say! });
    }

    const sync = () => {
      const empty = !draft.note.trim() && !draft.attach.length;
      wrap.classList.toggle("has-draft", !empty);
      sendNote.disabled = busy || empty;
      for (const b of buttons) if (b !== sendNote) b.disabled = busy;
      note.disabled = busy;
      chips.replaceChildren();
      for (const f of draft.attach) {
        const chip = el("span", "pw-chip", undefined, chips);
        this.icon(chip, "paperclip");
        el("span", undefined, basename(f), chip);
        chip.title = f;
        const x = el("button", "pw-chip-x", "×", chip);
        x.setAttribute("aria-label", `Remove ${basename(f)}`);
        x.onclick = () => {
          draft.attach = draft.attach.filter((a) => a !== f);
          sync();
        };
      }
    };
    sendNote.onclick = () => send({});
    note.oninput = () => {
      draft.note = note.value;
      sync();
    };
    note.onkeydown = (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !sendNote.disabled) {
        e.preventDefault();
        send({});
      }
    };
    const add = (p: string | undefined) => {
      if (p && !draft.attach.includes(p)) draft.attach.push(p);
      sync();
    };
    note.onpaste = (e) => {
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/"));
      if (!files.length) return;
      e.preventDefault();
      for (const f of files) {
        const ext = (f.type.split("/")[1] || "png").replace("jpeg", "jpg");
        void f
          .arrayBuffer()
          .then((buf) => this.backend.saveAttachment(buf, ext))
          .then(add)
          .catch((err) => this.host.notice(`Could not attach: ${String(err)}`));
      }
    };
    box.ondragover = (e) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      box.classList.add("is-drop");
    };
    box.ondragleave = () => box.classList.remove("is-drop");
    box.ondrop = (e) => {
      box.classList.remove("is-drop");
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (!files.length) return;
      e.preventDefault();
      for (const f of files) {
        const p = this.backend.droppedPath(f);
        if (!p || !this.backend.keepDropped) {
          add(p);
          continue;
        }
        // copy at once: a screenshot thumbnail's file is gone soon after the drop
        void this.backend
          .keepDropped(p)
          .then(add)
          .catch((err) => this.host.notice(`Could not attach: ${String(err)}`));
      }
    };
    sync();
  }

  private async send(c: Card, r: Reply): Promise<void> {
    const draft = this.drafts.get(c.id) ?? { note: "", attach: [] };
    const reply: Reply = { ...r };
    if (reply.comment === undefined && draft.note.trim()) reply.comment = draft.note.trim();
    if (draft.attach.length) reply.attach = [...draft.attach];
    if (reply.choice === undefined && !reply.comment && !reply.attach) return;
    this.busy.add(c.id);
    this.update(undefined, this.error);
    try {
      await this.backend.answer(c.id, reply);
      this.drafts.delete(c.id);
      this.host.notice(`Sent to ${c.project}. The waiting agent picks it up.`);
    } catch (err) {
      this.host.notice(`Could not answer ${c.id}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.busy.delete(c.id);
      this.host.refresh();
    }
  }

  /**
   * An answered or closed card: its title and your answer, folded. Click it to read the whole card
   * again and open what it carried.
   */
  private pastCard(c: Card, now: number): HTMLElement {
    const box = el("div", `pw-card pw-card-past pw-card-${c.status}`);
    box.dataset.cardId = c.id;
    const open = this.reopened.has(c.id);
    box.classList.toggle("is-open", open);
    const top = el("div", "pw-past-top", undefined, box);
    top.setAttribute("role", "button");
    top.tabIndex = 0;
    top.setAttribute("aria-expanded", String(open));
    this.cardHead(c, top, now);
    const title = el("div", "pw-past-title", undefined, top);
    this.refText(el("div", "pw-card-title", undefined, title), c.title, c);
    this.icon(title, "chevron-down", "pw-chevron");
    for (const a of c.answers.filter((x) => x.by === "human")) {
      const parts: string[] = [];
      if (a.choice !== undefined) parts.push(`${a.choice}${c.options?.[a.choice - 1] ? `. ${c.options[a.choice - 1]}` : ""}`);
      if (a.comment) parts.push(`“${a.comment}”`);
      if (a.attach?.length) parts.push(`${a.attach.length} attached`);
      const line = el("div", a.late ? "pw-answer is-late" : "pw-answer", undefined, top);
      this.icon(line, "corner-down-right").title = "Your answer";
      el("span", undefined, parts.join(", "), line);
      const away = this.elsewhere(a);
      if (a.late) {
        const n = el("span", "pw-meta", ` · not used: answered${a.dev ? ` on ${a.dev}` : ""} at the same time as the answer above`, line);
        n.title = "Two machines answered before either saw the other. The earlier answer stands.";
      } else if (away) el("span", "pw-meta", ` · on ${away}`, line);
    }
    if (c.status === "answered" && c.unrouted) {
      const n = el("div", "pw-delivery", "No session gets this answer: pick a lead with Help above.", top);
      n.title = "The session that asked has ended, or none did, and the project has no lead";
    } else if (c.status === "answered" && !waitingFor(c, this.snapshot?.listeners ?? []).length) {
      const n = el("div", "pw-delivery", "No agent is waiting. It gets your answer on its next turn.", top);
      n.title = "No `parawatch wait` is running for this project";
    }
    if (c.status === "closed" && (c.closeNote || c.dismissed)) {
      const line = el("div", `pw-answer pw-close-note${c.dismissed ? " is-dismissed" : ""}`, undefined, top);
      this.icon(line, c.dismissed ? "circle-slash" : "archive").title = c.dismissed ? "Dismissed without an answer" : "Closed";
      if (c.closeNote) el("span", undefined, c.closeNote, line);
    }
    const toggle = () => {
      if (this.reopened.has(c.id)) this.reopened.delete(c.id);
      else this.reopened.add(c.id);
      this.cardsSig = "";
      this.update(undefined, this.error);
    };
    top.onclick = (e) => {
      if ((e.target as HTMLElement).closest("button, a")) return;
      toggle();
    };
    top.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    };
    if (open) {
      // built only when opened, so a long list does not load every video
      const detail = el("div", "pw-past-detail", undefined, box);
      this.cardDetail(c, detail);
      const sent = c.answers.filter((x) => x.by === "human").flatMap((a) => a.attach ?? []);
      if (sent.length) {
        const media = sent.filter((f) => IMAGE.test(f) || VIDEO.test(f));
        const refs = el("div", "pw-refs", undefined, detail);
        for (const f of sent.filter((x) => !media.includes(x))) refs.appendChild(this.fileLink(f));
        if (!refs.childElementCount) refs.remove();
        if (media.length) this.media(media, el("div", "pw-media", undefined, detail));
      }
      if (!detail.childElementCount) el("div", "pw-meta pw-past-empty", "Nothing more on this card", detail);
    }
    return box;
  }

  /**
   * Pictures and videos at their own shape, in rows that fill the card (see layoutMedia), or in a
   * grid of one size when the card asks for one. Each carries its caption and the number of the
   * choice it belongs to; a comparison is one cell that switches between its pictures.
   */
  private media(files: string[], row: HTMLElement, c?: Card): void {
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
    const order = cells.flat();
    const grid = m?.grid && m.grid > 0 ? Math.min(m.grid, cells.length) : 0;
    if (grid) {
      row.classList.add("is-grid");
      row.dataset.cols = String(grid);
      row.style.setProperty("--pw-grid-cols", String(grid));
    }
    this.mediaSize.observe(row);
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
        // a video comparison keeps the same moment, and keeps playing if it was
        const now = layers[k];
        if (was instanceof HTMLVideoElement && now instanceof HTMLVideoElement) {
          const playing = !was.paused;
          was.pause();
          if (Number.isFinite(was.currentTime)) now.currentTime = was.currentTime;
          if (playing) void now.play().catch(() => {});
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
      this.choiceFlip.set(item, (n) => {
        if (n === undefined) return select(resting);
        resting = current;
        const k = members.findIndex((f) => option(f) === n);
        if (k >= 0) select(k);
      });
      item.title = members[0]!;
      this.withMenu(item, members[0]!);

      members.forEach((f, k) => {
        if (!(IMAGE.test(f) || VIDEO.test(f))) {
          frame.appendChild(this.fileLink(f));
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
        void this.backend.mediaUrl(f).then((url) => {
          if (url) {
            media.src = url;
            this.mediaUrls.set(f, url);
          } else media.replaceWith(this.fileLink(f));
        });
        if (!video) media.onclick = () => this.view(order, f, c);
      });
      // a comparison opens all at once in the viewer, side by side (and from there as a slider)
      if (members.filter((f) => IMAGE.test(f) || VIDEO.test(f)).length > 1) {
        const b = el("button", "pw-media-expand pw-media-compare", undefined, frame);
        this.host.icon(b, "columns-2");
        b.title = "Compare side by side";
        b.setAttribute("aria-label", `Compare ${members.map((f) => caption(f) ?? basename(f)).join(", ")} side by side`);
        b.onclick = (e) => {
          e.stopPropagation();
          const l = layers[current];
          if (l instanceof HTMLVideoElement) l.pause();
          this.view(order, members[current]!, c, "side");
        };
      }
      // a picture opens in the viewer over the window; a video plays where it is and has a button for it
      if (layers.some((l) => l instanceof HTMLVideoElement)) {
        const b = el("button", "pw-media-expand", undefined, frame);
        this.host.icon(b, "maximize-2");
        b.title = "View larger";
        b.setAttribute("aria-label", `View ${caption(members[0]!) ?? basename(members[0]!)} larger`);
        b.onclick = (e) => {
          e.stopPropagation();
          const l = layers[current];
          if (l instanceof HTMLVideoElement) l.pause();
          this.view(order, members[current]!, c);
        };
      }
    }
  }

  /** Lights the pictures that belong to choice `n` and dims the rest, while the pointer is on that choice. */
  private lightChoice(box: HTMLElement, n: number | undefined): void {
    const items = box.querySelectorAll<HTMLElement>(".pw-media-item[data-option]");
    if (!items.length) return;
    box.querySelectorAll<HTMLElement>(".pw-media-item").forEach((i) => {
      const on = n !== undefined && (i.dataset.option ?? "").split(" ").includes(String(n));
      i.classList.toggle("is-lit", on);
      i.classList.toggle("is-dim", n !== undefined && !on);
      this.choiceFlip.get(i)?.(n);
    });
  }

  /** Opens the viewer on `file`, with the other pictures and videos of the same card beside it. */
  private view(files: string[], file: string, c?: Card, mode?: ViewMode): void {
    const all = c?.attach ?? files;
    const at = (f: string) => all.indexOf(f);
    const items = files
      .filter((f) => (IMAGE.test(f) || VIDEO.test(f)) && this.mediaUrls.has(f))
      .map((f) => {
        const g = c?.media?.compare?.findIndex((x) => x.includes(at(f))) ?? -1;
        const o = c?.media?.options?.[at(f)] || undefined;
        return { file: f, src: this.mediaUrls.get(f)!, video: VIDEO.test(f), caption: c?.media?.captions?.[at(f)] || undefined, group: g >= 0 ? g : undefined, option: o };
      });
    const start = items.findIndex((x) => x.file === file);
    if (start < 0) {
      this.backend.open(file);
      return;
    }
    openViewer(
      this.root.ownerDocument,
      items,
      start,
      {
        icon: (e, name) => this.host.icon(e, name),
        openExternal: (f) => this.backend.open(f),
      },
      { mode },
    );
  }

  /**
   * A file the card names that this machine does not have: says so instead of failing to open.
   * One outside the folders kept in step stays on the machine that asked, so it says where it is
   * rather than that it is on its way.
   */
  private missingLink(f: string, c: Card): HTMLElement {
    const there = c.away?.includes(f) && c.dev ? c.dev : undefined;
    const b = el("button", "pw-ref pw-file is-missing");
    this.icon(b, there ? "monitor" : "cloud-off", "pw-btn-icon");
    el("span", undefined, there ? `${basename(f)} · on ${there}` : `${basename(f)} · not on this machine yet`, b);
    b.title = there
      ? `${f}\nOnly on ${there}: it is outside the shared folder, so it does not come here. Open it on ${there}.`
      : `${f}\nNot on this machine yet. A sync tool or cloud drive may still be bringing it, or it is only on the machine that asked.`;
    b.onclick = () =>
      this.host.notice(
        there
          ? `${basename(f)} is only on ${there}, outside the shared folder. Open it there; Copy takes its path.`
          : `${basename(f)} is not on this machine yet. If it is still syncing, it opens once it arrives. Copy takes the whole of what the card names.`,
        f,
      );
    this.withMenu(b, f);
    return b;
  }

  private fileLink(f: string, icon?: string, hint?: string): HTMLElement {
    const b = el("button", "pw-ref pw-file");
    this.icon(b, icon ?? (URL_RE.test(f) ? "link" : "paperclip"), "pw-btn-icon");
    el("span", undefined, basename(f), b);
    b.title = hint ? `${hint}: ${f}` : f;
    b.onclick = () => this.backend.open(f);
    this.withMenu(b, f);
    return b;
  }

  /** Right click shows the host's menu for the file instead of the page's own. */
  private withMenu(target: HTMLElement, file: string): void {
    const menu = this.backend.targetMenu;
    if (!menu) return;
    target.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      menu.call(this.backend, file);
    });
  }

  // ---------------------------------------------------------------- agents

  /**
   * The agents as a chart: one lane per run over the last hour, its active minutes drawn as
   * segments, now at the right edge. The whole block folds away to one line of counts.
   */
  // ---------------------------------------------------------------- board

  private renderBoard(now: number): void {
    const root = this.boardEl;
    root.replaceChildren();
    if (!this.snapshot) return;
    const m = boardModel(this.snapshot);
    const sum = el("div", "pw-board-sum", undefined, root);
    for (const mark of MARKS) {
      if (mark === "quiet") continue;
      const n = m.counts[mark];
      const b = el("button", `pw-board-count pw-mark-${mark}${n ? "" : " is-zero"}${this.boardFilter === mark ? " is-on" : ""}`, undefined, sum);
      el("span", "pw-board-dot", undefined, b);
      el("span", "pw-board-n", String(n), b);
      el("span", "pw-board-word", MARK_WORD[mark], b);
      b.title = `${MARK_HINT[mark]}. Click to show only these`;
      b.setAttribute("aria-pressed", String(this.boardFilter === mark));
      b.onclick = () => {
        this.boardFilter = this.boardFilter === mark ? undefined : mark;
        this.renderBoard(Date.now());
      };
    }
    if (m.todo) {
      const t = el("button", "pw-board-extra", undefined, sum);
      this.icon(t, KIND_ICON.todo);
      el("span", undefined, `${m.todo} to do`, t);
      t.title = "Things only you can do; nothing waits on them";
      t.onclick = () => this.feedJump('[data-sec^="todo:"]');
    }
    if (m.reviews.length) {
      const r = el("button", "pw-board-extra", undefined, sum);
      this.icon(r, "eye");
      el("span", undefined, `${m.reviews.length} review${m.reviews.length === 1 ? "" : "s"}`, r);
      r.title = m.reviews.map((p) => `${p.repo}#${p.number}: ${p.title}`).join("\n");
      r.onclick = () => this.feedJump('[data-sec="reviews"]');
    }
    const people = this.snapshot?.inbox ?? [];
    if (people.length) {
      const r = el("button", "pw-board-extra", undefined, sum);
      this.icon(r, "bell");
      el("span", undefined, `${people.length} from people`, r);
      r.title = people.map((t) => `${t.repo}${t.number !== undefined ? `#${t.number}` : ""}: ${inboxReason(t)}`).join("\n");
      r.onclick = () => this.feedJump('[data-sec="inbox"]');
    }
    const assigned = (this.snapshot?.issues ?? []).filter((i) => !i.aside);
    if (assigned.length) {
      const r = el("button", "pw-board-extra", undefined, sum);
      this.icon(r, "circle-dot");
      el("span", undefined, `${assigned.length} assigned`, r);
      r.title = assigned.map((i) => `${i.repo}#${i.number}: ${i.title}`).join("\n");
      r.onclick = () => this.feedJump('[data-sec="assigned"]');
    }

    const grid = el("div", "pw-board-grid", undefined, root);
    const show = (r: BoardRow) => !this.boardFilter || r.mark === this.boardFilter;
    let drawn = 0;
    for (const t of m.tiles) {
      const rows = t.rows.filter(show);
      const quiet = t.quiet.filter(show);
      if (!rows.length && !quiet.length) continue;
      drawn++;
      const box = el("div", `pw-bt pw-mark-${t.mark}`, undefined, grid);
      box.dataset.project = t.project;
      const head = el("div", "pw-bt-head", undefined, box);
      this.icon(head, "folder");
      el("span", "pw-bt-name", t.project === OTHER ? "Other" : t.project, head);
      const marks = el("span", "pw-bt-marks", undefined, head);
      for (const mark of MARKS) {
        const n = [...t.rows, ...t.quiet].filter((r) => r.mark === mark).length;
        if (n && mark !== "quiet") el("span", `pw-bt-mark pw-mark-${mark}`, String(n), marks).title = `${n} ${MARK_WORD[mark]}`;
      }
      for (const r of rows) box.appendChild(this.boardRow(r, now));
      if (quiet.length) {
        const open = this.boardOpen.has(t.project) || (!!this.boardFilter && !rows.length);
        if (open) for (const r of quiet) box.appendChild(this.boardRow(r, now));
        const more = el("button", "pw-br-more", open ? "Fold the quiet ones" : `+${quiet.length} idle or done`, box);
        more.title = quiet.map((r) => (r.run ? this.nameOf(r.run) : r.title)).join("\n");
        more.onclick = () => {
          if (this.boardOpen.has(t.project)) this.boardOpen.delete(t.project);
          else this.boardOpen.add(t.project);
          this.renderBoard(Date.now());
        };
      }
    }
    if (!drawn) el("div", "pw-empty", this.boardFilter ? `Nothing ${MARK_WORD[this.boardFilter]}.` : "No agent activity in the last hours.", grid);
  }

  /** One session on the board: a dot, its name, why, and what it is stopped on. */
  private boardRow(r: BoardRow, now: number): HTMLElement {
    const row = el("div", `pw-br pw-mark-${r.mark}`);
    row.dataset.mark = r.mark;
    el("span", "pw-board-dot", undefined, row).title = MARK_HINT[r.mark];
    const open = r.run && this.linkable(r.run);
    const name = el(open ? "a" : "span", "pw-br-title", undefined, row);
    if (r.run) this.putName(r.run, name);
    else name.textContent = r.title;
    const called = r.run ? this.nameOf(r.run) : r.title;
    if (r.run && !open) name.title = `${called}${r.run.device ? `: runs on ${r.run.device}, with no Remote Control link to open it from here` : ""}`;
    if (r.run && open) {
      const run = r.run;
      (name as HTMLAnchorElement).href = "#";
      name.title = `${called}${run.task ? ` (${run.task})` : ""}. ${this.openHint(run)}`;
      name.onclick = (e) => {
        e.preventDefault();
        this.activate(run);
      };
    }
    if (r.subs) el("span", "pw-br-subs", `+${r.subs}`, row).title = `${r.subs} subagent${r.subs === 1 ? "" : "s"} or job${r.subs === 1 ? "" : "s"} under it still going`;
    const chips = el("span", "pw-br-chips", undefined, row);
    for (const c of r.cards.slice(0, 3)) {
      const b = el("button", `pw-lane-card pw-kind-${c.kind}`, undefined, chips);
      this.icon(b, c.status === "answered" ? "life-buoy" : KIND_ICON[c.kind]);
      el("span", undefined, this.shortId(c.id), b);
      b.title = `${c.id}: ${c.title}. Click to go to the card`;
      b.onclick = () => this.focusCard(c.id);
    }
    for (const p of r.prs.slice(0, 2)) {
      const b = el("button", `pw-lane-card pw-lane-pr pw-pr-${PR_TONE[p.waitingOn] ?? "wait"}${p.stalled ? " is-stuck" : ""}`, undefined, chips);
      this.icon(b, "git-pull-request");
      el("span", undefined, `#${p.number}`, b);
      b.title = `${p.repo}#${p.number}: ${prWait(p)}\n${p.title}\nClick to open it`;
      b.onclick = () => this.backend.open(p.url);
      this.withMenu(b, p.url);
    }
    const rest = r.cards.length - Math.min(3, r.cards.length) + r.prs.length - Math.min(2, r.prs.length);
    if (rest > 0) el("span", "pw-lane-more", `+${rest}`, chips);
    el("span", "pw-br-note", r.note, row);
    if (r.device && this.snapshot?.devices?.others?.length) el("span", "pw-br-device", r.device, row);
    el("span", "pw-br-age", ago(r.at, now), row);
    return row;
  }

  /** Show the feed (when the board stands alone) and go to a section of it. */
  /** Show a Codex run as a conversation, in place of the board and the feed. */
  openChat(r: Run): void {
    if (!this.backend.chat) return;
    if (this.chat?.run.id === r.id) return;
    this.chat?.dispose();
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const pane = new ChatPane(
      r,
      this.backend.chat,
      { renderMarkdown: (md, e) => this.host.renderMarkdown(md, e), icon: (e, n) => this.host.icon(e, n), notice: (m) => this.host.notice(m), open: (t) => this.backend.open(t) },
      () => {
        this.closeChat();
        if (opener?.isConnected) opener.focus();
      },
      this.chatDrafts,
    );
    this.chat = pane;
    this.head.after(pane.root);
    this.root.classList.add("pw-chatting");
    pane.start();
  }

  closeChat(): void {
    if (!this.chat) return;
    this.chat.dispose();
    this.chat = undefined;
    this.root.classList.remove("pw-chatting");
  }

  private feedJump(selector: string): void {
    if (!this.split && this.mode === "board") this.setView("feed");
    this.reveal(selector, "start");
  }

  private renderAgents(now: number): void {
    if (this.dragging) return;
    const root = this.agentsEl;
    root.replaceChildren();
    root.style.setProperty("--pw-who-f", String(this.who));
    const runs = this.snapshot?.runs ?? [];
    const working = runs.filter((r) => r.state === "working" || r.state === "waiting").length;
    const head = el("div", "pw-agents-head", undefined, root);
    head.setAttribute("role", "button");
    head.tabIndex = 0;
    const lead = el("div", "pw-agents-title", undefined, head);
    const chevron = el("span", "pw-chevron", undefined, lead);
    this.host.icon(chevron, "chevron-down");
    this.badge(lead, "activity", working, `${working} agent${working === 1 ? "" : "s"} working, ${runs.length} in the last hours`, working ? "" : "is-zero");
    // the axis starts with how far back it reaches, which the human can change there
    const axis = el("div", "pw-axis", undefined, head);
    this.spanPicker(axis);
    el("span", undefined, `−${spanLabel(this.span / 2)}`, axis).setAttribute("aria-hidden", "true");
    el("span", undefined, "now", axis).setAttribute("aria-hidden", "true");
    const body = el("div", "pw-agents-body", undefined, root);
    this.foldable(root, head, "agents");
    if (!runs.length) {
      el("div", "pw-empty", this.snapshot ? "No agent activity in the last hours." : "Loading…", body);
      return;
    }
    // minutes in the chart count back from when the snapshot was taken
    const at = this.snapshot ? Date.parse(this.snapshot.generatedAt) : now;
    for (const g of groupRuns(runs, now, this.expanded)) {
      const rows = this.projectLanes(body, g, at, now);
      for (const row of g.rows) rows.appendChild("run" in row ? this.runRow(row, now, at) : this.foldRow(row, now));
    }
    this.divider(root);
  }

  /** How far back the chart reaches: a small menu in its head. */
  private spanPicker(parent: HTMLElement): void {
    const pick = el("select", "pw-span dropdown", undefined, parent) as HTMLSelectElement;
    pick.title = "How far back the lanes reach";
    pick.setAttribute("aria-label", "How far back the lanes reach");
    for (const m of CHART_SPANS) {
      const o = el("option", undefined, `−${spanLabel(m)}`, pick) as HTMLOptionElement;
      o.value = String(m);
      o.selected = m === this.span;
    }
    // the head folds the chart on a click or Enter; the menu is not part of that
    pick.onclick = (e) => e.stopPropagation();
    pick.onkeydown = (e) => e.stopPropagation();
    pick.onchange = () => {
      this.span = Number(pick.value);
      saveSpan(this.span);
      this.renderAgents(Date.now());
    };
  }

  /**
   * The line between the names and the lanes. Dragging it shares the width between them;
   * a double click puts it back. Arrow keys move it too.
   */
  private divider(root: HTMLElement): void {
    const bar = el("div", "pw-divider", undefined, root);
    bar.setAttribute("role", "separator");
    bar.setAttribute("aria-orientation", "vertical");
    bar.setAttribute("aria-label", "Width of the names");
    bar.setAttribute("aria-valuemin", String(Math.round(WHO_MIN * 100)));
    bar.setAttribute("aria-valuemax", String(Math.round(WHO_MAX * 100)));
    bar.tabIndex = 0;
    bar.title = "Drag to share the width between names and lanes; double-click to reset";
    const set = (f: number) => {
      this.who = Math.min(WHO_MAX, Math.max(WHO_MIN, f));
      root.style.setProperty("--pw-who-f", String(this.who));
      bar.setAttribute("aria-valuenow", String(Math.round(this.who * 100)));
    };
    set(this.who);
    const at = (x: number) => {
      const r = root.getBoundingClientRect();
      // rows keep 12px of padding on each side; the share is of what is between
      return (x - r.left - ROW_PAD) / Math.max(1, r.width - 2 * ROW_PAD);
    };
    bar.onpointerdown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      this.dragging = true;
      root.classList.add("is-resizing");
    };
    bar.onpointermove = (e) => {
      if (this.dragging && bar.hasPointerCapture(e.pointerId)) set(at(e.clientX));
    };
    const end = (e: PointerEvent) => {
      if (!this.dragging) return;
      if (bar.hasPointerCapture(e.pointerId)) bar.releasePointerCapture(e.pointerId);
      this.dragging = false;
      root.classList.remove("is-resizing");
      saveWho(this.who);
    };
    bar.onpointerup = end;
    bar.onpointercancel = end;
    bar.ondblclick = () => {
      set(WHO_DEFAULT);
      saveWho(this.who);
    };
    bar.onkeydown = (e) => {
      const step = e.key === "ArrowLeft" ? -0.02 : e.key === "ArrowRight" ? 0.02 : 0;
      if (!step) return;
      e.preventDefault();
      set(this.who + step);
      saveWho(this.who);
    };
  }

  /**
   * A project's block in the chart: a tinted head row whose lane is every run of the project at
   * once, so a folded project still shows when it was busy, and a rule above it.
   */
  private projectLanes(parent: HTMLElement, g: Group, at: number, now: number): HTMLElement {
    const other = g.name === OTHER;
    const box = el("div", "pw-fold-group pw-proj", undefined, parent);
    box.dataset.sec = `agents:${g.name}`;
    const head = el("div", "pw-fold-head pw-proj-head", undefined, box);
    head.setAttribute("role", "button");
    head.tabIndex = 0;
    const who = el("div", "pw-proj-who", undefined, head);
    const chevron = el("span", "pw-chevron", undefined, who);
    this.host.icon(chevron, "chevron-down");
    const tile = el("span", `pw-tile pw-tone-${other ? "closed" : "project"}`, undefined, who);
    this.host.icon(tile, "folder");
    el("span", "pw-fold-name", other ? "Other" : g.name, who);
    const all = g.rows.flatMap((r) => ("run" in r ? [r.run] : r.folded));
    if (g.working) this.badge(who, "activity", g.working, `${g.working} working`, "pw-proj-working");
    head.title = `${other ? "Not in a registered project" : g.name}: ${all.length} run${all.length === 1 ? "" : "s"}${g.working ? `, ${g.working} working` : ""}. The lane is all of them together`;
    const minutes = [...new Set(all.flatMap((r) => r.activity ?? []))].sort((a, b) => a - b);
    const sum = this.lane({ ...all[0]!, activity: minutes, state: g.working ? "working" : "idle" }, at, now);
    sum.classList.add("pw-lane-sum");
    head.appendChild(sum);
    const body = el("div", "pw-fold-body", undefined, box);
    this.foldable(box, head, `agents:${g.name}`);
    return body;
  }

  /** A session that asked the human something in chat: open it to answer. */
  private askRow(r: Run, now: number): HTMLElement {
    const row = el("div", `pw-ask${r.asks!.blocked ? " is-blocked" : ""}`);
    const top = el("div", "pw-ask-top", undefined, row);
    const who = el("a", "pw-ask-who", this.nameOf(r), top);
    (who as HTMLAnchorElement).href = "#";
    who.title = "Open this session to answer";
    who.onclick = (e) => {
      e.preventDefault();
      void this.backend.goto(r.id).catch((err) => this.host.notice(err instanceof Error ? err.message : String(err)));
    };
    if (r.project) el("span", "pw-meta", r.project + (r.task ? ` / ${r.task}` : ""), top);
    el("span", "pw-meta pw-ask-age", ago(r.asks!.at ?? r.lastActivity, now), top);
    el("div", "pw-ask-text", clean(r.asks!.text), row);
    row.title =
      r.asks!.via === "permission"
        ? "The session is held by a permission prompt: approve or deny the tool call in the session"
        : r.asks!.via === "wrap_up"
          ? "The session's end-of-turn summary asks you this"
          : "The session's last message ends with this question";
    return row;
  }

  /** A pull request: what it waits on and since when, and the session that owns it. */
  /** A GitHub notification from another person: why it is here, and a way to mark it read. */
  private inboxRow(t: InboxThread, now: number): HTMLElement {
    const row = el("div", "pw-pr pw-issue pw-inbox");
    row.dataset.focus = `inbox:${t.key}`;
    const top = el("div", "pw-pr-top", undefined, row);
    this.siteSlot(this.icon(top, t.kind === "pr" ? "git-pull-request" : t.kind === "issue" ? "circle-dot" : "message-square", "pw-pr-icon"), siteForPr(t));
    const label = el("a", "pw-pr-label", t.number !== undefined ? `${t.repo.split("/")[1]}#${t.number}` : t.repo, top);
    (label as HTMLAnchorElement).href = "#";
    label.title = `Open ${t.url}${this.backend.inboxDone ? ", and mark it read" : ""}`;
    label.onclick = (e) => {
      e.preventDefault();
      this.backend.open(t.url);
      if (this.backend.inboxDone) void this.backend.inboxDone(t.key).then(() => this.host.refresh(), () => {});
    };
    this.withMenu(label, t.url);
    el("span", "pw-pr-wait", inboxReason(t), top);
    el("span", "pw-meta", ago(t.at, now), top).title = `Last news ${new Date(t.at).toLocaleString()}`;
    if (this.backend.inboxDone) {
      const b = el("button", "pw-issue-aside clickable-icon", undefined, top);
      this.host.icon(b, "check");
      b.title = "Mark read, here and on GitHub";
      b.setAttribute("aria-label", "Mark read");
      b.onclick = () => void this.backend.inboxDone!(t.key).then(() => this.host.refresh(), (err) => this.host.notice(err instanceof Error ? err.message : String(err)));
    }
    el("div", "pw-pr-title", t.title, row);
    const pr = t.item ? this.snapshot?.prs?.find((p) => p.key === t.item) : undefined;
    if (pr?.session || t.project) {
      const own = el(pr?.session ? "a" : "span", "pw-meta pw-pr-owner", undefined, row);
      this.icon(own, pr?.session ? "bot" : "folder");
      el("span", undefined, pr?.sessionTitle ?? pr?.project ?? t.project ?? "", own);
      if (pr?.session) {
        (own as HTMLAnchorElement).href = "#";
        own.title = "Open the session that owns this pull request";
        own.onclick = (e) => {
          e.preventDefault();
          void this.backend.goto(pr.session!).catch((err) => this.host.notice(err instanceof Error ? err.message : String(err)));
        };
      }
    }
    return row;
  }

  /** One change on a pull request or an issue today: when, what, and whose session it is. */
  private newsRow(n: NewsItem, now: number): HTMLElement {
    const tone = NEWS_TONE[n.change] ?? "";
    const row = el("div", `pw-news${tone ? ` is-${tone}` : ""}`);
    el("span", "pw-news-age", ago(n.at, now), row).title = new Date(n.at).toLocaleString();
    const label = el("a", "pw-pr-label", n.label ?? `${n.repo.split("/")[1]}#${n.number}`, row);
    (label as HTMLAnchorElement).href = "#";
    label.title = `Open ${n.url}`;
    label.onclick = (e) => {
      e.preventDefault();
      this.backend.open(n.url);
    };
    this.withMenu(label, n.url);
    el("span", "pw-news-what", newsWords(n), row);
    const title = el("span", "pw-news-title", n.title ?? "", row);
    if (n.text) title.title = n.text;
    if (n.session) {
      const own = el("a", "pw-meta pw-pr-owner", undefined, row);
      this.icon(own, "bot");
      el("span", undefined, n.sessionTitle ?? n.project ?? n.session.slice(0, 8), own);
      (own as HTMLAnchorElement).href = "#";
      own.title = "Open the session that owns this pull request";
      own.onclick = (e) => {
        e.preventDefault();
        void this.backend.goto(n.session!).catch((err) => this.host.notice(err instanceof Error ? err.message : String(err)));
      };
    }
    return row;
  }

  /**
   * A deployment waiting for the human: where it goes, what, who started it. Approve and Reject
   * each take a second press that names what happens, so a stray tap deploys nothing.
   */
  private deployRow(d: DeployView, now: number): HTMLElement {
    const row = el("div", "pw-pr pw-deploy");
    row.dataset.focus = `deploy:${d.key}`;
    const top = el("div", "pw-pr-top", undefined, row);
    this.siteSlot(this.icon(top, "rocket", "pw-pr-icon"), siteForPr(d));
    const where = `${d.repo.split("/")[1]} ${d.environments.join(", ")}`;
    const label = el("a", "pw-pr-label", where, top);
    (label as HTMLAnchorElement).href = "#";
    label.title = `Open ${d.url}`;
    label.onclick = (e) => {
      e.preventDefault();
      this.backend.open(d.url);
    };
    this.withMenu(label, d.url);
    el("span", "pw-pr-wait", d.startedBy ? `${d.workflow} by ${d.startedBy}` : d.workflow, top);
    el("span", "pw-meta", ago(d.since, now), top).title = `Waiting since ${new Date(d.since).toLocaleString()}`;
    el("div", "pw-pr-title", d.title, row);
    const acts = el("div", "pw-deploy-acts", undefined, row);
    if (d.error) el("div", "pw-deploy-error", `Not done: ${d.error}`, row);
    if (d.asking || this.deploySending.has(d.key)) {
      const verb = (d.asking?.decision ?? this.deployConfirm.get(d.key)) === "rejected" ? "Rejecting" : "Approving";
      el("span", "pw-meta", d.asking ? `${verb} on ${d.asking.to}…` : `${verb}…`, acts);
      return row;
    }
    if (!this.backend.deployDecide) {
      el("span", "pw-meta", "Approve it on GitHub, or from the Parawatch app", acts);
      return row;
    }
    const again = () => {
      this.cardsSig = "";
      this.update(undefined, this.error);
    };
    const asked = this.deployConfirm.get(d.key);
    if (asked) {
      const go = el("button", `pw-deploy-btn ${asked === "approved" ? "is-go" : "is-stop"}`, asked === "approved" ? `Deploy to ${d.environments.join(", ")}` : "Reject it", acts);
      go.onclick = () => {
        this.deploySending.add(d.key);
        again();
        void this.backend.deployDecide!(d.key, asked).then(
          () => {
            this.deploySending.delete(d.key);
            this.deployConfirm.delete(d.key);
            this.host.refresh();
          },
          (err) => {
            this.deploySending.delete(d.key);
            this.deployConfirm.delete(d.key);
            again();
            this.host.notice(err instanceof Error ? err.message : String(err));
          },
        );
      };
      const no = el("button", "pw-deploy-btn", "Cancel", acts);
      no.onclick = () => {
        this.deployConfirm.delete(d.key);
        again();
      };
      return row;
    }
    for (const [text, decision] of [
      ["Approve", "approved"],
      ["Reject", "rejected"],
    ] as const) {
      const b = el("button", `pw-deploy-btn${decision === "approved" ? " is-go" : ""}`, text, acts);
      b.onclick = () => {
        this.deployConfirm.set(d.key, decision);
        again();
      };
    }
    return row;
  }

  /** An issue assigned to the human: who gave it and when, and the latest word from someone else. */
  private issueRow(i: IssueView, now: number): HTMLElement {
    const row = el("div", `pw-pr pw-issue${i.aside ? " is-aside" : ""}`);
    row.dataset.issue = i.key;
    row.dataset.focus = `issue:${i.key}`;
    const top = el("div", "pw-pr-top", undefined, row);
    this.siteSlot(this.icon(top, "circle-dot", "pw-pr-icon"), siteForPr(i));
    const label = el("a", "pw-pr-label", `${i.repo.split("/")[1]}#${i.number}`, top);
    (label as HTMLAnchorElement).href = "#";
    label.title = `Open ${i.url}`;
    label.onclick = (e) => {
      e.preventDefault();
      this.backend.open(i.url);
    };
    this.withMenu(label, i.url);
    const fresh = i.lastOther && i.lastOther.at > (i.assignedAt ?? "") ? i.lastOther : undefined;
    el("span", "pw-pr-wait", fresh ? `${fresh.by} wrote` : i.assignedBy ? `from ${i.assignedBy}` : "assigned", top);
    const at = fresh?.at ?? i.assignedAt;
    if (at) el("span", "pw-meta", ago(at, now), top).title = fresh ? `${fresh.by} commented ${new Date(fresh.at).toLocaleString()}` : `Assigned ${new Date(at).toLocaleString()}`;
    if (this.backend.issueAside) {
      const b = el("button", "pw-issue-aside clickable-icon", undefined, top);
      this.host.icon(b, i.aside ? "undo-2" : "archive");
      const tip = i.aside ? "Bring back" : "Set aside until someone else comments";
      b.title = tip;
      b.setAttribute("aria-label", tip);
      b.onclick = () =>
        void this.backend.issueAside!(i.key, !i.aside).then(() => this.host.refresh(), (err) => this.host.notice(err instanceof Error ? err.message : String(err)));
    }
    el("div", "pw-pr-title", i.title, row);
    if (i.project) {
      const own = el("span", "pw-meta pw-pr-owner", undefined, row);
      this.icon(own, "folder");
      el("span", undefined, i.project, own);
    }
    return row;
  }

  private prRow(p: PrView, now: number): HTMLElement {
    const row = el("div", `pw-pr${p.stalled ? " is-stuck" : ""}${p.yourTurn && !p.seen ? " is-unseen" : ""}`);
    row.dataset.pr = p.key;
    row.dataset.focus = `pr:${p.key}`;
    const top = el("div", "pw-pr-top", undefined, row);
    this.siteSlot(this.icon(top, "git-pull-request", "pw-pr-icon"), siteForPr(p));
    const label = el("a", "pw-pr-label", `${p.repo.split("/")[1]}#${p.number}`, top);
    (label as HTMLAnchorElement).href = "#";
    label.title = `Open ${p.url}`;
    label.onclick = (e) => {
      e.preventDefault();
      this.backend.open(p.url);
    };
    this.withMenu(label, p.url);
    el("span", "pw-pr-wait", prWait(p), top);
    el("span", "pw-meta", ago(p.since, now), top).title = `Waiting on this since ${new Date(p.since).toLocaleString()}`;
    if (this.backend.ignorePr && (p.yourTurn || p.ignored)) {
      const b = el("button", "pw-issue-aside clickable-icon", undefined, top);
      this.host.icon(b, p.ignored ? "undo-2" : "eye-off");
      const tip = p.ignored ? "Bring back to your turn" : "Ignore: not yours to review or merge. It comes back when someone reviews or comments";
      b.title = tip;
      b.setAttribute("aria-label", tip);
      b.onclick = () =>
        void this.backend.ignorePr!(p.key, !p.ignored).then(() => this.host.refresh(), (err) => this.host.notice(err instanceof Error ? err.message : String(err)));
    }
    el("div", "pw-pr-title", p.title, row);
    if (p.session || p.project) {
      const own = el(p.session ? "a" : "span", "pw-meta pw-pr-owner", undefined, row);
      this.icon(own, "bot");
      el("span", undefined, p.sessionTitle ?? p.project ?? p.session!.slice(0, 8), own);
      if (p.session) {
        (own as HTMLAnchorElement).href = "#";
        own.title = "Open the session that owns this pull request";
        own.onclick = (e) => {
          e.preventDefault();
          void this.backend.goto(p.session!).catch((err) => this.host.notice(err instanceof Error ? err.message : String(err)));
        };
      }
    }
    return row;
  }

  private runIcon(r: Run): string {
    if (r.role === "lead") return "network";
    if (r.kind === "declared") return "timer";
    if (r.kind === "subagent") return "corner-down-right";
    return "terminal";
  }

  /** The session a run works under: itself, or the session its subagent or job belongs to. */
  private rootOf(r: Run): Run {
    const byId = new Map((this.snapshot?.runs ?? []).map((x) => [x.id, x]));
    let root = r;
    for (let i = 0; root.parent && byId.has(root.parent) && i < 8; i++) root = byId.get(root.parent)!;
    return root;
  }

  /**
   * Whether a click can open the run's session: a Claude Code session on this machine opens in the
   * Claude app, one elsewhere through its Remote Control link. A subagent opens its session.
   */
  private canOpen(r: Run): boolean {
    const root = this.rootOf(r);
    if (root.runtime !== "claude-code" || root.kind !== "session") return false;
    return !root.device || !!root.remote;
  }

  /** A Codex run opens as a conversation here, when the host can show one; another machine's through that machine. */
  private canChat(r: Run): boolean {
    return r.runtime === "codex" && !!this.backend.chat;
  }

  private linkable(r: Run): boolean {
    return this.canChat(r) || this.canOpen(r);
  }

  /** What a click on a run's name does: a Codex conversation here, or its Claude session. */
  private activate(r: Run): void {
    if (this.canChat(r)) return this.openChat(r);
    void this.backend.goto(r.id).catch((err) => this.host.notice(err instanceof Error ? err.message : String(err)));
  }

  private openHint(r: Run): string {
    if (this.canChat(r)) return r.device ? `Open this Codex conversation from ${r.device}: read it and send it messages` : "Open this Codex conversation here: read it and send it messages";
    const root = this.rootOf(r);
    const where = root.device ? `on ${root.device}, through Remote Control` : "in the Claude app";
    return root === r ? `Open this session ${where}` : `Open ${runLabel(root, this.runTitles).main}, the session it works under, ${where}`;
  }

  /** Open cards this run opened that it may be stopped on (a to-do waits on nothing). */
  private openCardsOf(r: Run): Card[] {
    if (r.kind === "declared") return [];
    const same = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);
    return (this.snapshot?.cards ?? []).filter((c) => c.status === "open" && c.kind !== "todo" && c.session && same(c.session, r.id));
  }

  /** A card's id as this machine shows it: short for its own cards. */
  private shortId(id: string): string {
    const me = this.snapshot?.devices?.me;
    return me && id.startsWith(`${me}-`) ? id.slice(me.length + 1) : id;
  }

  /** Open pull requests this run owns, the ones waiting longest first. */
  private prsOf(r: Run): PrView[] {
    const same = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);
    return (this.snapshot?.prs ?? []).filter((p) => p.session && same(p.session, r.id) && !(p.reviewRequested && !p.mine));
  }

  /**
   * What a run waits on, at the "now" end of its lane: its open cards first, then its pull requests,
   * three at most. A click goes to the card, or to the pull request in its section.
   */
  private laneCards(lane: HTMLElement, cards: Card[], prs: PrView[]): void {
    lane.removeAttribute("aria-hidden");
    const wrap = el("div", "pw-lane-cards", undefined, lane);
    const shownCards = cards.slice(0, prs.length ? 2 : 3);
    const shownPrs = prs.slice(0, 3 - shownCards.length);
    for (const c of shownCards) {
      const b = el("button", `pw-lane-card pw-kind-${c.kind}`, undefined, wrap);
      this.icon(b, KIND_ICON[c.kind]);
      el("span", undefined, this.shortId(c.id), b);
      b.title = `Waits on card ${c.id}: ${c.title}. Click to go to the card`;
      b.onclick = (e) => {
        e.stopPropagation();
        this.focusCard(c.id);
      };
    }
    for (const p of shownPrs) {
      const b = el("button", `pw-lane-card pw-lane-pr pw-pr-${PR_TONE[p.waitingOn] ?? "wait"}${p.stalled ? " is-stuck" : ""}`, undefined, wrap);
      this.icon(b, "git-pull-request");
      el("span", undefined, `#${p.number} ${PR_SHORT[p.waitingOn] ?? p.waitingOn}`, b);
      b.title = `${p.repo}#${p.number}: ${prWait(p)}\n${p.title}\nClick to go to the pull request; right click to open it`;
      b.onclick = (e) => {
        e.stopPropagation();
        this.reveal(`[data-pr="${CSS.escape(p.key)}"]`, "center");
      };
      // right click: Open Link, Copy Link
      this.withMenu(b, p.url);
    }
    const rest = [...cards.slice(shownCards.length).map((c) => `${c.id}: ${c.title}`), ...prs.slice(shownPrs.length).map((p) => `${p.repo}#${p.number}: ${prWait(p)}`)];
    if (rest.length) el("span", "pw-lane-more", `+${rest.length}`, wrap).title = rest.join("\n");
  }

  private runRow({ run: r, depth }: RunNode, now: number, at: number): HTMLElement {
    const row = el("div", `pw-run pw-state-${r.state}${r.role === "lead" ? " is-lead" : ""}${depth ? " is-child" : ""}`);
    row.style.setProperty("--pw-depth", String(depth));
    const who = el("div", "pw-run-who", undefined, row);
    const mark = el("span", "pw-run-mark", undefined, who);
    this.siteSlot(this.icon(mark, this.runIcon(r), "pw-run-icon"), siteForRun(r));
    if (r.role === "lead") this.icon(mark, "network", "pw-run-lead");
    el("span", "pw-run-dot", undefined, mark);
    const service = serviceName(r);
    mark.title = `${service ? `${service} ${r.kind}` : r.kind === "declared" ? "declared job" : `${r.runtime} ${r.kind}`}${r.role === "lead" ? " (lead)" : ""} · ${STATE_LABEL[r.state]}`;
    const text = el("div", "pw-run-text", undefined, who);
    const title = el("span", "pw-run-title", undefined, text);
    this.putName(r, title);
    if (this.linkable(r)) {
      title.classList.add("is-link");
      title.title = this.openHint(r);
      title.setAttribute("role", "link");
      title.tabIndex = 0;
      const go = () => this.activate(r);
      title.onclick = go;
      title.onkeydown = (e) => {
        if (e.key === "Enter") go();
      };
    }
    const cards = this.openCardsOf(r);
    const prs = this.prsOf(r);
    const waits = cards.length && r.state !== "working" && !r.done;
    // a session with nothing left but its pull requests says which one and on what
    const waitsPr = !waits && !r.asks && !r.done && !r.error && prs.length > 0 && r.state !== "working" ? prs[0] : undefined;
    const what = r.error
      ? `unreadable: ${r.error}`
      : waits
        ? `waits on ${this.shortId(cards[0]!.id)}: ${clean(cards[0]!.title)}${cards.length > 1 ? ` (+${cards.length - 1})` : ""}`
        : r.done
        ? `done · ${clean(r.done)}`
        : r.asks
          ? `${r.asks.blocked ? "blocked" : "asks"}: ${clean(r.asks.text)}`
          : waitsPr
            ? `PR #${waitsPr.number}: ${prWait(waitsPr)}${prs.length > 1 ? ` (+${prs.length - 1})` : ""}`
            : clean((r.state === "idle" && r.recap) || r.action);
    if (r.repeats) el("span", "pw-run-repeats", `×${r.repeats + 1}`, text).title = `${r.repeats + 1} runs of this scheduled task; the newest is shown`;
    const sub = el("div", "pw-run-sub", undefined, text);
    if (waits) sub.classList.add("is-waiting-card");
    else if (waitsPr) sub.classList.add(waitsPr.stalled ? "is-waiting-pr-stuck" : "is-waiting-pr");
    else if (r.asks) sub.classList.add(r.asks.blocked ? "is-blocked" : "is-asking");
    el("span", "pw-run-age", ago(r.lastActivity, now), sub);
    if (r.device) el("span", "pw-run-device", `on ${r.device}`, sub);
    const settings = settingsLine(r);
    if (settings) el("span", "pw-run-model", settings, sub).title = settingsFull(r) ?? "";
    if (what || r.state === "stalled") el("span", "pw-run-action", r.state === "stalled" ? `stalled${what ? ` · ${what}` : ""}` : what, sub);
    const lane = this.lane(r, at, now);
    row.appendChild(lane);
    if (cards.length || prs.length) this.laneCards(lane, cards, prs);
    const hide = el("button", "pw-run-hide clickable-icon", undefined, row);
    this.host.icon(hide, "eye-off");
    hide.title = "Hide until it does something new";
    hide.setAttribute("aria-label", "Hide until it does something new");
    hide.onclick = () =>
      void this.backend.hideRun(r.id).then(() => this.host.refresh(), (err) => this.host.notice(err instanceof Error ? err.message : String(err)));
    row.title = [
      r.name && r.work && r.name !== r.work ? `${r.name}\nWorking on: ${r.work}` : this.nameOf(r),
      `${STATE_LABEL[r.state]}${r.lastActivity ? `, last activity ${new Date(r.lastActivity).toLocaleTimeString()}` : ""}`,
      `${r.runtime} ${r.kind} · ${r.id}${r.device ? ` · on ${r.device}` : ""}`,
      settingsFull(r) ?? "",
      r.cwd ?? "",
      clean(r.action),
    ]
      .filter(Boolean)
      .join("\n");
    return row;
  }

  /** One lane of the chart: the run's active minutes, merged into segments. */
  private lane(r: Run, at: number, now: number): HTMLElement {
    const lane = el("div", "pw-lane");
    lane.setAttribute("aria-hidden", "true");
    // the snapshot may be a little old; slide the chart so its right edge stays at now
    const shift = Math.max(0, Math.floor((now - at) / 60_000));
    const span = this.span;
    const mins = (r.activity ?? []).map((m) => m + shift).filter((m) => m < span);
    const live = r.state === "working" || r.state === "waiting";
    const bad = r.state === "stalled" || r.state === "failed";
    for (let i = 0; i < mins.length; ) {
      let j = i;
      while (j + 1 < mins.length && mins[j + 1] === mins[j]! + 1) j++;
      const newest = mins[i]!;
      const oldest = mins[j]!;
      const seg = el("i", undefined, undefined, lane);
      seg.style.left = `${((span - 1 - oldest) / span) * 100}%`;
      seg.style.width = `${((oldest - newest + 1) / span) * 100}%`;
      if (i === 0 && newest <= 1 && live) seg.className = "is-live";
      if (i === 0 && bad) seg.className = "is-bad";
      i = j + 1;
    }
    return lane;
  }

  private foldRow(f: FoldNode, now: number): HTMLElement {
    const row = el("div", "pw-run pw-fold is-child");
    row.style.setProperty("--pw-depth", String(f.depth));
    const who = el("div", "pw-run-who", undefined, row);
    this.icon(who, "chevrons-down", "pw-run-icon");
    const text = el("div", "pw-run-text", undefined, who);
    el("span", "pw-run-title", `${f.folded.length} finished`, text);
    const newest = f.folded.map((r) => r.lastActivity ?? "").sort().pop();
    el("div", "pw-run-sub", ago(newest, now), text);
    el("div", "pw-lane", undefined, row).setAttribute("aria-hidden", "true");
    row.title = f.folded.map((r) => this.nameOf(r)).join("\n");
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    const toggle = () => {
      this.expanded.add(f.parent);
      this.renderAgents(Date.now());
    };
    row.onclick = toggle;
    row.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") toggle();
    };
    return row;
  }
}

const COLLAPSED_KEY = "parawatch:collapsed";
const VIEW_KEY = "parawatch:view";
const SPAN_KEY = "parawatch:chart-span";
const WHO_KEY = "parawatch:chart-names";
/** the side padding of a chart row, which the divider's share leaves out */
const ROW_PAD = 12;

/** A span on the chart's axis: minutes below two hours, else hours. */
export function spanLabel(minutes: number): string {
  return minutes < 120 ? `${minutes}m` : `${+(minutes / 60).toFixed(1)}h`;
}

function loadSpan(): number {
  try {
    const v = Number(window.localStorage.getItem(SPAN_KEY));
    return CHART_SPANS.includes(v) ? v : DEFAULT_SPAN;
  } catch {
    return DEFAULT_SPAN;
  }
}
function saveSpan(v: number): void {
  try {
    window.localStorage.setItem(SPAN_KEY, String(v));
  } catch {
    // storage unavailable; the pick lasts for this session only
  }
}
function loadWho(): number {
  try {
    const v = Number(window.localStorage.getItem(WHO_KEY));
    return v >= WHO_MIN && v <= WHO_MAX ? v : WHO_DEFAULT;
  } catch {
    return WHO_DEFAULT;
  }
}
function saveWho(v: number): void {
  try {
    window.localStorage.setItem(WHO_KEY, v.toFixed(3));
  } catch {
    // storage unavailable; the width lasts for this session only
  }
}
/** From this width the board and the feed sit side by side. */
const SPLIT_WIDTH = 980;

const MARK_WORD: Record<Mark, string> = { you: "need you", stopped: "stopped", running: "running", others: "waiting", quiet: "quiet" };
const MARK_HINT: Record<Mark, string> = {
  you: "Waits on you: a card, a question in chat, a permission prompt, or no session to take an answer",
  stopped: "Stopped: stalled, failed, or its pull request is stuck",
  running: "Running now",
  others: "Waiting on others: reviewers, CI, or an answer it has not picked up",
  quiet: "Idle or done",
};

function loadView(): "board" | "feed" {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "board" ? "board" : "feed";
  } catch {
    return "feed";
  }
}
function saveView(v: "board" | "feed"): void {
  try {
    window.localStorage.setItem(VIEW_KEY, v);
  } catch {
    // storage unavailable; the pick lasts for this session only
  }
}

function loadCollapsed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function saveCollapsed(s: Set<string>): void {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...s]));
  } catch {
    // storage unavailable; the state lasts for this session only
  }
}
