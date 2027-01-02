/**
 * The panel: what needs the human, what runs, what waits on others and what is done, in two layouts
 * over the same data. The inbox reads one thing at a time; the board shows every project at once.
 * This class holds the state and does things; the components in views.tsx and detail.tsx draw it.
 * Every change draws the whole tree again in one go (Preact touches only what differs), so a field
 * being typed in, a syllable being composed and a playing video stay as they are.
 */
import { h, render } from "preact";
import { fly, morph, ring, settle, spots } from "./motion";
import { isUnread } from "../../../src/core/exchanges.js";
import { isLeft } from "../../../src/core/needs.js";
import { drawShot, type Shot } from "./shot";
import { allNeeds, answeredCards, doneItems, inProject, needItem, pastItems, replyItems, runningItems, todoItems, waitingItems, type Item, type Listed, type View, VIEW_WORD, VIEWS } from "./model";
import type { GalleryContext } from "./gallery";
import { runLabelText, type RunTitles } from "./runTitle";
import type { Backend, Card, Exchange, PastCards, Reply, Run, Snapshot } from "./types";
import { App } from "./views";

/** What the panel needs from its host (the desktop app, the phone, or the harness page). */
export interface PanelHost {
  renderMarkdown(md: string, el: HTMLElement): void;
  icon(el: HTMLElement, name: string): void;
  /** a short message; `copy` is what its Copy button copies when that is not the message itself */
  notice(message: string, copy?: string): void;
  /** Ask for a fresh snapshot now. */
  refresh(): void;
  /** Read the sources again now (GitHub too), then refresh; the Refresh button. Hosts without it only refresh. */
  reload?(): Promise<void>;
  /** Add the host's own controls beside Refresh (the desktop app's settings). */
  decorateHead?(row: HTMLElement): void;
}

export interface Draft {
  note: string;
  attach: string[];
}

export type Layout = "inbox" | "board";
/** narrow: one thing at a time; mid: list and detail; wide: the running sessions beside them too */
export type Size = "narrow" | "mid" | "wide";

const MID = 860;
const WIDE = 1320;
/** Spans the timeline can show, in minutes; the runs' `activity` goes back a day. */
export const CHART_SPANS = [30, 60, 180, 360, 720, 1440];
/** how long a new pull request on the human's turn must be on screen to count as seen */
const SEEN_AFTER_MS = 2000;
/** how long what someone else finished stays on screen before the next thing takes its place */
const LINGER_MS = 1800;
/** a handled row the next snapshots still carry comes back after this long */
const GONE_MS = 15_000;
/** past cards come this many at a time */
const PAST_PAGE = 100;
/** a machine's button waits this long for its second press */
const SURE_MS = 6000;
/** a search waits this long for the next letter */
const TYPING_MS = 150;

const LAYOUT_KEY = "parawatch:layout";
const SPAN_KEY = "parawatch:chart-span";
const RAIL_KEY = "parawatch:running-column";

function remembered(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function remember(key: string, v: string): void {
  try {
    window.localStorage.setItem(key, v);
  } catch {
    // storage unavailable; the pick lasts for this session only
  }
}

export const said = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The text field the human is typing in, if any. */
export function typingIn(): HTMLElement | undefined {
  const a = document.activeElement as HTMLElement | null;
  if (!a) return undefined;
  if (a instanceof HTMLTextAreaElement || a.isContentEditable) return a;
  if (a instanceof HTMLInputElement && !["button", "checkbox", "radio", "submit", "range", "color", "file"].includes(a.type)) return a;
  return undefined;
}

export class Panel {
  snapshot?: Snapshot;
  error?: string;
  layout: Layout = remembered(LAYOUT_KEY) === "board" ? "board" : "inbox";
  size: Size = "narrow";
  /** the running column beside the inbox is folded to a strip, to read in more room */
  railFolded = remembered(RAIL_KEY) === "folded";
  view: View = "you";
  /** the project the view `project` shows */
  project?: string;
  /** the only project past cards are looked up in, when the human picked one there */
  pastProject?: string;
  /** what the detail shows: `card:<id>`, `pr:<key>`, `run:<id>`, ... */
  sel?: string;
  /** which way the selection last moved, so the detail comes in from there */
  dir: 1 | -1 = 1;
  /** how far back the timeline reaches, in minutes */
  span: number;
  drafts = new Map<string, Draft>();
  chatDrafts = new Map<string, string>();
  /** cards and rows whose action is on its way */
  busy = new Set<string>();
  /** what the human just handled: gone from the lists before the next snapshot says so */
  gone = new Map<string, number>();
  /** folds the human opened or closed, by name */
  folds = new Map<string, boolean>();
  /** sessions whose finished subagents show */
  expanded = new Set<string>();
  /** the choice a number key picked, waiting for Enter */
  armed?: number;
  /** the choice just pressed, and where, for its sweep */
  pressed?: { card: string; choice: number };
  /** deployments whose Approve or Reject was pressed once and waits for the second press */
  confirm = new Map<string, "approved" | "rejected">();
  /** the machine last picked in the menu */
  machine?: string;
  /** the machine's button pressed once, waiting for the second press */
  sure?: string;
  private sureTimer?: ReturnType<typeof setTimeout>;
  /** the Codex run whose conversation shows, kept when a snapshot no longer lists it */
  held?: Run;
  /** closed cards as last looked up, and what for */
  past?: PastCards;
  pastText = "";
  pastError?: string;
  private pastLimit = PAST_PAGE;
  /** counts the lookups, so a slow one does not replace a later one */
  private pastAsk = 0;
  private pastTimer?: ReturnType<typeof setTimeout>;
  private lastClosed = "";
  /** the card last read, so it stays when no list carries it any more */
  private kept?: Card;
  reloading = false;
  runTitles: RunTitles = "both";
  /** the answer that was read just now and is still open: it keeps its place in the list */
  private reading?: string;
  /** counts up when the host's own controls have to be drawn again */
  headVersion = 0;
  gallery: GalleryContext;
  /** the lists as they last were, so what follows a handled row can take its place */
  private lastList: string[] = [];
  private linger?: ReturnType<typeof setTimeout>;
  private seenTimer?: ReturnType<typeof setTimeout>;
  private readTimer?: ReturnType<typeof setTimeout>;
  /** a mouse button or finger is down: a redraw waits so the click lands on what was under it */
  private pressing = false;
  private stale = false;
  /** site icons by site; "" when there is none, so it is not asked for again */
  private siteIcons = new Map<string, string>();
  private sizer = new ResizeObserver(() => this.fit());

  constructor(
    readonly root: HTMLElement,
    readonly backend: Backend,
    readonly host: PanelHost,
  ) {
    const span = Number(remembered(SPAN_KEY));
    this.span = CHART_SPANS.includes(span) ? span : 60;
    root.classList.add("pw-panel");
    // a panel drawn here before (the phone paired again) lets go of the page first
    render(null, root);
    root.replaceChildren();
    this.gallery = {
      mediaUrl: (f) => backend.mediaUrl(f),
      urls: new Map(),
      open: (t) => backend.open(t),
      icon: (e, n) => host.icon(e, n),
      menu: (e, f) => this.menu(e, f),
      mediaMenu: (e, f, shot) => this.mediaMenu(e, f, shot),
    };
    root.addEventListener("pointerdown", () => (this.pressing = true));
    const up = () => {
      if (!this.pressing) return;
      this.pressing = false;
      if (this.stale) setTimeout(() => !this.pressing && this.draw(), 0);
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    const look = () => this.watchSeen();
    window.addEventListener("focus", look);
    window.addEventListener("focus", () => this.measureBar());
    document.addEventListener("visibilitychange", look);
    root.addEventListener("scroll", look, { passive: true, capture: true });
    document.addEventListener("keydown", (e) => this.key(e));
    this.sizer.observe(root);
    this.fit(true);
    this.draw();
  }

  // ---------------------------------------------------------------- drawing

  update(snapshot: Snapshot | undefined, error?: string): void {
    if (snapshot) this.snapshot = snapshot;
    this.error = error;
    const closed = (snapshot?.cards ?? []).filter((c) => c.status === "closed").map((c) => c.id).join();
    if (snapshot && closed !== this.lastClosed) {
      this.lastClosed = closed;
      if (this.view === "past") this.lookUp();
    }
    if (this.pressing) {
      this.stale = true;
      return;
    }
    this.draw();
  }

  /** Draw everything again; rows that moved glide to their place. */
  draw(): void {
    this.stale = false;
    this.settleGone();
    this.follow();
    const before = spots(this.root);
    this.paint();
    settle(this.root, before);
    this.watchSeen();
  }

  private paint(): void {
    render(h(App, { p: this }), this.root);
  }

  /** How much room a scroll bar takes here: none where it lies over the page, which changes when a mouse is connected. */
  private measureBar(): void {
    const box = document.createElement("div");
    box.style.cssText = "position:absolute;visibility:hidden;width:50px;height:50px;overflow-y:scroll";
    this.root.appendChild(box);
    const wide = box.offsetWidth - box.clientWidth;
    box.remove();
    this.root.style.setProperty("--scrollbar", `${wide}px`);
  }

  private fit(first = false): void {
    if (first) this.measureBar();
    const w = this.root.clientWidth;
    const size: Size = w >= WIDE ? "wide" : w >= MID ? "mid" : "narrow";
    if (size === this.size && !first) return;
    this.size = size;
    this.root.classList.remove("is-narrow", "is-mid", "is-wide");
    this.root.classList.add(`is-${size}`);
    if (!first) this.draw();
  }

  // ---------------------------------------------------------------- lists

  nameOf = (r: Run): string => runLabelText(r, this.runTitles);

  /** The rows of a list: of every project, or for `project` all lists of the one picked. */
  items(view: View = this.view): Item[] {
    const s = this.snapshot;
    if (!s) return [];
    if (view === "project") return this.projectItems();
    if (view === "machines") return [];
    const all =
      view === "you"
        ? allNeeds(s).map((n) => needItem(n, this.nameOf))
        : view === "todo"
          ? todoItems(s)
          : view === "running"
            ? runningItems(s, this.nameOf)
            : view === "waiting"
              ? waitingItems(s)
              : view === "replies"
                ? replyItems(s, this.nameOf, this.sel === this.reading ? this.sel : undefined)
              : view === "past"
                ? pastItems(this.answered(), this.past?.cards ?? [], s, !!this.pastText.trim())
                : doneItems(s);
    return all.filter((i) => (view === "you" || view === "todo" ? !this.gone.has(i.key) : view !== "past" || !this.pastProject || inProject(i.project, this.pastProject)));
  }

  /** What each list has of the project picked, under the list's name. What a list folds away comes last. */
  private projectItems(): Item[] {
    // of what was said, only what is going on: the days before are looked up in their own list
    const all = VIEWS.flatMap((v) => this.items(v).filter((i) => inProject(i.project, this.project!) && (v !== "replies" || !i.dated)).map((i) => (i.tucked ? i : { ...i, group: VIEW_WORD[v], was: i.group })));
    // a session that asks something needs the human and runs: it is listed once, where it comes first
    const once = all.filter((i, n) => all.findIndex((x) => x.key === i.key) === n);
    return [...once.filter((i) => !i.tucked), ...once.filter((i) => i.tucked)];
  }

  /** A card, open or closed. */
  card(id: string): Card | undefined {
    const c = this.snapshot?.cards.find((x) => x.id === id) ?? this.past?.cards.find((x) => x.id === id);
    if (c) this.kept = c;
    return c ?? (this.kept?.id === id ? this.kept : undefined);
  }

  /** The rows of a list that are on screen, in order: the ones folded away are left out. */
  shown(view: View = this.view): Item[] {
    return this.items(view).filter((i) => !i.tucked || this.folds.get(`${view}:${i.group}`));
  }

  /** Forget handled rows once a snapshot agrees, or when it goes on disagreeing. */
  private settleGone(): void {
    if (!this.gone.size) return;
    const still = new Set([...allNeeds(this.snapshot).map((n) => n.key), ...(this.snapshot ? todoItems(this.snapshot).map((i) => i.key) : [])]);
    for (const [k, at] of this.gone) if (!still.has(k) || Date.now() - at > GONE_MS) this.gone.delete(k);
  }

  /**
   * Keep something on the reading side. In the inbox the first thing that needs the human opens on
   * its own; when it is handled here the next takes its place, and when it ends elsewhere (merged on
   * GitHub, answered on the phone) it stays a moment so the human sees what became of it.
   */
  private follow(): void {
    const list = this.turn();
    if (this.layout !== "inbox" || this.size === "narrow" || !this.follows()) {
      this.lastList = list;
      return;
    }
    if (!this.sel) {
      // a to-do can wait, so it does not open on its own
      const you = new Set(this.items("you").map((i) => i.key));
      this.sel = list.find((k) => you.has(k));
    } else if (list.includes(this.sel)) {
      if (this.linger) clearTimeout(this.linger);
      this.linger = undefined;
    } else if (this.gone.has(this.sel)) {
      this.sel = this.after(this.sel, list);
      this.dir = 1;
    } else if (this.lastList.includes(this.sel) && !this.linger && !this.drafts.get(this.sel)?.note.trim()) {
      const was = this.sel;
      const next = this.after(was, list);
      this.linger = setTimeout(() => {
        this.linger = undefined;
        if (this.sel !== was || !this.follows() || this.drafts.get(was)?.note.trim()) return;
        this.dir = 1;
        const now = this.turn();
        this.sel = next && now.includes(next) ? next : now[0];
        this.draw();
      }, LINGER_MS);
      return; // the old list is still what says where it stood
    }
    if (!this.linger) this.lastList = list;
  }

  /** The list on screen is one the human works through: handling a row brings the next. */
  private follows(): boolean {
    return this.view === "you" || this.view === "project";
  }

  /** What is the human's to handle in the list on screen, in its order: with a project, its to-dos too. */
  private turn(): string[] {
    const all = this.view === "project" ? [...this.items("you"), ...this.items("todo")].filter((i) => inProject(i.project, this.project!)) : this.items("you");
    return all.map((i) => i.key);
  }

  /** What takes the place of a row that left: the next one that is still there, else the last. */
  private after(key: string, list: string[]): string | undefined {
    const i = this.lastList.indexOf(key);
    return this.lastList.slice(i + 1).find((k) => list.includes(k)) ?? list[list.length - 1];
  }

  // ---------------------------------------------------------------- moving around

  setLayout(l: Layout): void {
    if (l === this.layout) return;
    morph(this.root, () => {
      this.layout = l;
      remember(LAYOUT_KEY, l);
      if (l === "board") this.sel = undefined;
      this.follow();
      this.paint();
    });
  }

  setView(v: View): void {
    if (v === this.view && !(this.size === "narrow" && this.sel)) return;
    const order = [...VIEWS, "past"];
    this.dir = order.indexOf(v) >= order.indexOf(this.view) ? 1 : -1;
    this.view = v;
    this.sel = undefined;
    this.armed = undefined;
    if (v === "past") this.lookUp();
    this.draw();
  }

  // ---------------------------------------------------------------- closed cards

  /** Look only through this project's, or through every one's again. */
  setPastProject(p: string | undefined): void {
    this.pastProject = p;
    this.sel = undefined;
    this.pastLimit = PAST_PAGE;
    this.lookUp();
    this.draw();
  }

  searchPast(text: string): void {
    this.pastText = text;
    this.pastLimit = PAST_PAGE;
    this.lookUp(TYPING_MS);
    this.draw();
  }

  /** The next ones back, once the last lookup is in. */
  olderPast(): void {
    if (!this.past || this.past.cards.length < this.pastLimit) return;
    this.pastLimit += PAST_PAGE;
    this.lookUp();
  }

  /** Answered cards the search has that are not closed. One the last lookup had closed is listed there. */
  private answered(): Card[] {
    const closed = new Set(this.past?.cards.map((c) => c.id));
    return this.snapshot ? answeredCards(this.snapshot, this.pastText).filter((c) => !closed.has(c.id)) : [];
  }

  /** How many past cards there are for the search, in the picked project and in each. */
  pastCount(): { total: number; projects: { name: string; n: number }[] } {
    const n = new Map(this.past?.projects.map((x) => [x.name, x.n]));
    const mine = this.answered();
    for (const c of mine) n.set(c.project, (n.get(c.project) ?? 0) + 1);
    if (this.pastProject && !n.has(this.pastProject)) n.set(this.pastProject, 0);
    return {
      total: (this.past?.total ?? 0) + mine.filter((c) => !this.pastProject || c.project === this.pastProject).length,
      projects: [...n].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
    };
  }

  private lookUp(wait = 0): void {
    const ask = this.backend.past;
    if (!ask) return;
    if (this.pastTimer) clearTimeout(this.pastTimer);
    const n = ++this.pastAsk;
    this.pastTimer = setTimeout(() => {
      ask({ text: this.pastText, project: this.pastProject, limit: this.pastLimit })
        .then((got) => ({ got, err: undefined }), (e: unknown) => ({ got: this.past, err: said(e) }))
        .then(({ got, err }) => {
          if (n !== this.pastAsk) return;
          this.past = got;
          this.pastError = err;
          if (this.pressing) this.stale = true;
          else this.draw();
        });
    }, wait);
  }

  /** Bring up a card that closed too long ago to be in the snapshot. */
  private async findPast(id: string): Promise<void> {
    const got = await this.backend.past?.({ text: id, limit: 5000 }).catch(() => undefined);
    const c = got?.cards.find((x) => x.id === id);
    if (!c) return;
    this.kept = c;
    this.pastProject = undefined;
    this.view = "past";
    this.pastText = id;
    this.pastLimit = PAST_PAGE;
    this.lookUp();
    this.sel = `card:${id}`;
    this.armed = undefined;
    this.draw();
  }

  /** Show everything of one project in the inbox, from the menu or the board. */
  openProject(p: string): void {
    if (this.layout === "board") return this.toInbox("project", p);
    if (this.view === "project" && p === this.project && !(this.size === "narrow" && this.sel)) return;
    this.dir = 1;
    this.view = "project";
    this.project = p;
    this.sel = undefined;
    this.armed = undefined;
    this.draw();
  }

  /** Show the to-dos of every project in the inbox, from the board. */
  openTodos(): void {
    this.toInbox("todo");
  }

  /** Show the machines, with `name` in view. */
  openMachines(name?: string): void {
    if (this.layout === "board") this.toInbox("machines");
    else this.setView("machines");
    this.machine = name;
    this.draw();
    if (name) this.root.querySelector(`[data-machine-row="${name}"]`)?.scrollIntoView?.({ block: "start" });
  }

  /** Do what a machine's button says, on its second press. */
  async machineDo(machine: string, label: string): Promise<void> {
    const key = `machine:${machine}:${label}`;
    if (this.busy.has(key)) return;
    if (this.sure !== key) {
      this.sure = key;
      if (this.sureTimer) clearTimeout(this.sureTimer);
      this.sureTimer = setTimeout(() => {
        this.sure = undefined;
        this.draw();
      }, SURE_MS);
      return this.draw();
    }
    this.sure = undefined;
    this.busy.add(key);
    this.draw();
    try {
      const out = await this.backend.machineDo!(machine, label);
      this.host.notice(out.trim().split("\n").pop()?.slice(0, 200) || `${label}: done on ${machine}`);
    } catch (err) {
      this.host.notice(said(err));
    } finally {
      this.busy.delete(key);
      this.draw();
    }
  }

  private toInbox(view: View, project?: string): void {
    morph(this.root, () => {
      this.layout = "inbox";
      remember(LAYOUT_KEY, "inbox");
      if (project !== undefined) this.project = project;
      this.view = view;
      this.sel = undefined;
      this.follow();
      this.paint();
    });
  }

  select(key: string | undefined): void {
    if (key === this.sel) return;
    const list = this.shown().map((i) => i.key);
    if (key && this.sel) this.dir = list.indexOf(key) >= list.indexOf(this.sel) ? 1 : -1;
    if (this.linger) clearTimeout(this.linger);
    this.linger = undefined;
    const was = this.sel;
    this.armed = undefined;
    const go = () => {
      this.sel = key;
      this.draw();
    };
    // a sheet that opens or shuts over the board, or a page on a narrow window, grows out of its row
    if ((this.layout === "board" || this.size === "narrow") && !(key && was)) morph(this.root, go);
    else go();
  }

  back(): void {
    this.select(undefined);
  }

  toggleFold(name: string, open: boolean): void {
    this.folds.set(name, open);
    this.draw();
  }

  setSpan(minutes: number): void {
    this.span = minutes;
    remember(SPAN_KEY, String(minutes));
    this.draw();
  }

  /** Draw the host's own controls again, for when they change. */
  redrawHead(): void {
    this.headVersion++;
    this.draw();
  }

  /** Show sessions by their own name, by the work they claimed, or both. */
  setRunTitles(mode: RunTitles): void {
    if (mode === this.runTitles) return;
    this.runTitles = mode;
    this.draw();
  }

  /** Bring one card up, wherever it is listed. */
  focusCard(id: string): void {
    if (!this.reveal(`card:${id}`)) void this.findPast(id);
  }

  /**
   * Bring what a notification was about up: `pr:<key>`, `issue:<key>`, `inbox:<key>`,
   * `deploy:<key>`, a card as `card:<id>`, or `news` for what landed. False when there is nothing
   * here to show for it (the caller then opens its page).
   */
  focusTarget(target: string): boolean {
    if (target === "news") {
      if (!this.snapshot?.news?.length) return false;
      if (this.layout === "board") this.setLayout("inbox");
      this.setView("done");
      return true;
    }
    if (this.reveal(target)) return true;
    const key = target.replace(/^(pr|issue|inbox):/, "");
    return key !== target && !!this.snapshot?.news?.some((n) => n.key === key) && this.reveal(`news:${key}`);
  }

  /** Show a Codex run as a conversation. */
  openChat(r: Run): void {
    this.reveal(`run:${r.id}`);
  }

  private reveal(key: string): boolean {
    const view = VIEWS.find((v) => this.items(v).some((i) => i.key === key));
    const known = view || (key.startsWith("card:") && this.snapshot?.cards.some((c) => `card:${c.id}` === key)) || (key.startsWith("news:") && this.snapshot?.news?.some((n) => `news:${n.key}` === key)) || (key.startsWith("run:") && this.snapshot?.runs.some((r) => `run:${r.id}` === key));
    if (!known) return false;
    if (this.layout === "inbox") {
      // the project on screen stays when it is one of its own
      if (this.view !== "project" || !this.items().some((i) => i.key === key)) this.view = view ?? (key.startsWith("news:") ? "done" : this.view);
      const item = this.items().find((i) => i.key === key);
      if (item?.tucked) this.folds.set(`${this.view}:${item.group}`, true);
    }
    this.sel = key;
    this.armed = undefined;
    this.draw();
    const row = this.row(key);
    row?.scrollIntoView?.({ block: "nearest" });
    if (row) ring(row);
    return true;
  }

  /** The row on screen for a key: in a list, the running column, or on the board. */
  row(key: string): HTMLElement | null {
    return this.root.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]:not(.pw-detail)`);
  }

  foldRail(folded: boolean): void {
    morph(this.root, () => {
      this.railFolded = folded;
      remember(RAIL_KEY, folded ? "folded" : "open");
      this.paint();
    });
  }

  private key(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.isComposing || !this.snapshot || !this.root.isConnected) return;
    if (document.querySelector(".pw-viewer")) return;
    // the host shows something else in place of the panel (its settings)
    if (this.root.hidden || (document.body.classList.contains("is-settings") && this.root.offsetParent === null)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.shiftKey && !e.altKey && (e.key === "1" || e.key === "2")) {
      e.preventDefault();
      return this.setLayout(e.key === "1" ? "inbox" : "board");
    }
    // by its place on the keyboard: with Option the key types another character
    const nth = e.altKey && !mod && !e.shiftKey ? /^Digit([1-9])$/.exec(e.code)?.[1] : undefined;
    const list = nth && this.lists()[Number(nth) - 1];
    if (list) {
      e.preventDefault();
      // the arrows go through the list just opened, and an answer half written is kept
      (document.activeElement as HTMLElement | null)?.blur?.();
      if (this.layout === "board") this.setLayout("inbox");
      return this.setView(list);
    }
    if (typingIn()) {
      if (e.key === "Escape") (document.activeElement as HTMLElement).blur();
      return;
    }
    if (mod || e.altKey) return;
    const on = document.activeElement as HTMLElement | null;
    const card = this.sel?.startsWith("card:") ? this.snapshot.cards.find((c) => `card:${c.id}` === this.sel) : undefined;
    if (e.key === "Escape") {
      if (this.armed !== undefined) {
        this.armed = undefined;
        return this.draw();
      }
      if (this.sel && (this.layout === "board" || this.size === "narrow")) this.back();
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && on?.closest(".pw-side .pw-nav")) {
      e.preventDefault();
      this.stepMenu(on, e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "ArrowRight" && on?.closest(".pw-side .pw-nav")) {
      e.preventDefault();
      on.blur();
      if (!this.sel) this.step(1);
      if (this.sel) focusRow(this.row(this.sel));
    } else if (e.key === "ArrowLeft" && this.layout === "inbox" && (!on || on === document.body || on.closest(".pw-listcol"))) {
      const menu = this.root.querySelector<HTMLElement>(".pw-side .pw-nav [aria-current]");
      if (!menu) return;
      e.preventDefault();
      menu.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "j" || e.key === "k") {
      if (this.layout === "board" || on?.closest("select")) return;
      e.preventDefault();
      this.step(e.key === "ArrowDown" || e.key === "j" ? 1 : -1);
    } else if (/^[1-9]$/.test(e.key) && card && (card.status === "open" || isLeft(card, this.snapshot!)) && card.options && Number(e.key) <= card.options.length) {
      this.armed = this.armed === Number(e.key) ? undefined : Number(e.key);
      this.draw();
    } else if (e.key === "Enter" && this.armed !== undefined && card) {
      e.preventDefault();
      const n = this.armed;
      this.armed = undefined;
      void this.send(card, { choice: n }, this.root.querySelector<HTMLElement>(`[data-choice="${n}"]`));
    } else if (e.key === "r" && this.sel) {
      const note = this.root.querySelector<HTMLTextAreaElement>(".pw-detail .pw-note");
      if (note) {
        e.preventDefault();
        note.focus();
      }
    }
  }

  /** The lists in the menu, in its order. */
  lists(): Listed[] {
    return this.backend.past ? [...VIEWS, "past"] : VIEWS;
  }

  /** From one entry of the menu to the next, opening it: a list of every project, or one project. */
  private stepMenu(on: HTMLElement, by: 1 | -1): void {
    const entries = [...this.root.querySelectorAll<HTMLElement>(".pw-side .pw-nav button")];
    const next = entries[entries.indexOf(on.closest("button")!) + by];
    if (!next) return;
    next.focus();
    next.scrollIntoView?.({ block: "nearest" });
    const { view, project, machine } = next.dataset;
    if (machine !== undefined) this.openMachines(machine);
    else if (project !== undefined) this.openProject(project);
    else if (view) this.setView(view as View);
  }

  /** Move the selection up or down the list on screen. */
  step(by: 1 | -1): void {
    const list = this.shown();
    if (!list.length) return;
    const i = list.findIndex((x) => x.key === this.sel);
    const next = list[i < 0 ? 0 : Math.min(list.length - 1, Math.max(0, i + by))]!;
    const held = !!document.activeElement?.closest(".pw-listcol [data-key]");
    this.select(next.key);
    const row = this.row(next.key);
    // Enter opens the row that is lit, not the one the arrows left
    if (held) focusRow(row);
    row?.scrollIntoView?.({ block: "nearest" });
  }

  // ---------------------------------------------------------------- doing things

  /** Answer a card. The answer flies to the session that asked, and the next thing comes up. */
  async send(c: Card, r: Reply, from?: HTMLElement | null): Promise<void> {
    const key = `card:${c.id}`;
    const draft = this.drafts.get(key) ?? { note: "", attach: [] };
    const reply: Reply = { ...r };
    if (reply.comment === undefined && draft.note.trim()) reply.comment = draft.note.trim();
    if (draft.attach.length) reply.attach = [...draft.attach];
    if (reply.choice === undefined && !reply.comment && !reply.attach) return;
    if (this.busy.has(key)) return;
    const began = Date.now();
    this.busy.add(key);
    if (reply.choice !== undefined) this.pressed = { card: c.id, choice: reply.choice };
    this.draw();
    try {
      await this.backend.answer(c.id, reply);
      // let the press be seen before the card goes
      await wait(Math.max(0, 320 - (Date.now() - began)));
      this.drafts.delete(key);
      const label = reply.choice !== undefined ? (c.options?.[reply.choice - 1]?.split(/[:.]/)[0] ?? String(reply.choice)).slice(0, 34) : "Sent";
      this.leave(key, from, label, c.session ? `run:${c.session}` : undefined);
      this.host.notice(`Sent to ${c.project}. ${c.unrouted ? "It waits until the project has a lead." : "The waiting agent picks it up."}`);
    } catch (err) {
      this.host.notice(`Could not answer ${c.id}: ${said(err)}`);
    } finally {
      this.busy.delete(key);
      this.pressed = undefined;
      this.draw();
      this.host.refresh();
    }
  }

  /** Send what is written under an exchange to its session, and show the exchange it begins. */
  async writeOn(x: Exchange): Promise<void> {
    const key = `said:${x.id}`;
    const d = this.drafts.get(key);
    const text = d?.note.trim() || undefined;
    if ((!text && !d?.attach.length) || this.busy.has(key) || !this.backend.exchangeReply) return;
    this.busy.add(key);
    this.draw();
    try {
      const id = await this.backend.exchangeReply(x.id, { text, attach: d!.attach.length ? [...d!.attach] : undefined });
      this.drafts.delete(key);
      const s = this.snapshot;
      // here at once; the next snapshot says the same
      if (s?.exchanges && !s.exchanges.some((y) => y.id === id)) {
        const { answer: _a, answeredAt: _b, later: _l, stopped: _s, read: _r, ...rest } = x;
        this.snapshot = { ...s, exchanges: [{ ...rest, id, at: new Date().toISOString(), said: text ?? "(a picture)", to: x.id, waiting: true }, ...s.exchanges.map((y) => (y.id === x.id ? { ...y, read: true } : y))] };
      }
      if (this.sel === key) this.sel = `said:${id}`;
    } catch (err) {
      this.host.notice(`Could not send it: ${said(err)}`);
    } finally {
      this.busy.delete(key);
      this.draw();
      this.host.refresh();
    }
  }

  /** Take a handled row off the screen, with its label flying to where it went. */
  private leave(key: string, from: HTMLElement | null | undefined, label: string, to?: string): void {
    const start = from?.isConnected ? from.getBoundingClientRect() : undefined;
    this.gone.set(key, Date.now());
    if (this.sel === key) {
      if (this.layout === "board" || this.size === "narrow") this.sel = undefined;
      else if (this.follows()) {
        // on to the next at once, also when a snapshot already said it is handled
        if (this.linger) clearTimeout(this.linger);
        this.linger = undefined;
        this.dir = 1;
        this.sel = this.after(key, this.turn());
      }
    }
    this.draw();
    const run = to ? this.snapshot?.runs.find((r) => r.id === to.slice(4) || r.id.startsWith(to.slice(4))) : undefined;
    fly(start, (run && this.row(`run:${run.id}`)) ?? this.root.querySelector<HTMLElement>('[data-view="waiting"]'), label, this.root);
  }

  /** Do something about a row and take it off the list; `label` flies off when it worked. */
  async act(key: string, what: () => Promise<void>, failed: string, label?: string, from?: HTMLElement | null): Promise<void> {
    if (this.busy.has(key)) return;
    this.busy.add(key);
    this.draw();
    try {
      await what();
      if (label !== undefined) this.leave(key, from, label);
    } catch (err) {
      this.host.notice(failed ? `${failed}: ${said(err)}` : said(err));
    } finally {
      this.busy.delete(key);
      this.draw();
      this.host.refresh();
    }
  }

  /** Decide on a deployment; the second press, which names what happens, does it. */
  async decide(key: string, decision: "approved" | "rejected"): Promise<void> {
    await this.act(`deploy:${key}`, () => this.backend.deployDecide!(key, decision), "");
    this.confirm.delete(key);
    this.draw();
  }

  /** Open a session. `about` goes on the clipboard, to paste there; a card brings its own line. */
  goto(target: string, ok?: string, about?: string): void {
    void (about ? this.backend.goto(target, about) : this.backend.goto(target)).then(
      () => ok && this.host.notice(ok),
      (err) => this.host.notice(said(err)),
    );
  }

  async reload(): Promise<void> {
    if (!this.host.reload) return this.host.refresh();
    if (this.reloading) return;
    this.reloading = true;
    this.draw();
    try {
      await this.host.reload();
    } catch (err) {
      this.host.notice(said(err));
    } finally {
      this.reloading = false;
      this.draw();
    }
  }

  /** Right click shows the host's menu for the file or page instead of the browser's own. */
  menu(target: HTMLElement, file: string): void {
    const menu = this.backend.targetMenu;
    if (!menu) return;
    target.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      menu.call(this.backend, file);
    });
  }

  /** The menu of a picture: the file's, and copying what is shown, names and all. */
  private mediaMenu(e: MouseEvent, file: string, shot: Shot | undefined): void {
    if (!this.backend.targetMenu) return;
    e.preventDefault();
    e.stopPropagation();
    const label = shot && shot.parts.length > 1 ? "Copy Comparison" : "Copy Image";
    this.backend.targetMenu(file, shot && this.backend.copyImage ? { label, run: () => void this.copyShot(shot) } : undefined);
  }

  private async copyShot(shot: Shot): Promise<void> {
    try {
      await this.backend.copyImage!(await (await drawShot(shot)).arrayBuffer());
      this.host.notice(shot.parts.length > 1 ? "Comparison copied" : "Image copied");
    } catch (err) {
      this.host.notice(`Could not copy: ${said(err)}`);
    }
  }

  // ---------------------------------------------------------------- what a run can do

  /** The session a run works under: itself, or the session its subagent or job belongs to. */
  rootOf(r: Run): Run {
    const byId = new Map((this.snapshot?.runs ?? []).map((x) => [x.id, x]));
    let root = r;
    for (let i = 0; root.parent && byId.has(root.parent) && i < 8; i++) root = byId.get(root.parent)!;
    return root;
  }

  /**
   * Whether the run's session can be opened: a Claude Code session on this machine opens in the
   * Claude app, one elsewhere through its Remote Control link. A subagent opens its session.
   */
  canOpen(r: Run): boolean {
    const root = this.rootOf(r);
    if (root.runtime !== "claude-code" || root.kind !== "session") return false;
    return !root.device || !!root.remote;
  }

  /** A Codex run opens as a conversation here, when the host can show one; another machine's through that machine. */
  canChat(r: Run): boolean {
    return r.runtime === "codex" && !!this.backend.chat;
  }

  openHint(r: Run): string {
    const root = this.rootOf(r);
    const where = root.device ? `on ${root.device}, through Remote Control` : "in the Claude app";
    return root === r ? `Open this session ${where}` : `Open ${this.nameOf(root)}, the session it works under, ${where}`;
  }

  /** The machine something came from, when it is not this one (shared logs only). */
  elsewhere(c: { dev?: string }): string | undefined {
    const me = this.snapshot?.devices?.me;
    return me && c.dev && c.dev !== me ? c.dev : undefined;
  }

  /** A card's id as this machine shows it: short for its own cards. */
  shortId(id: string): string {
    const me = this.snapshot?.devices?.me;
    return me && id.startsWith(`${me}-`) ? id.slice(me.length + 1) : id;
  }

  // ---------------------------------------------------------------- site icons

  /** The service's own icon, once it is here. Asked for once per site, and never waited for. */
  siteIcon(site: string | undefined): string | undefined {
    if (!site || !this.backend.siteIcon) return undefined;
    const known = this.siteIcons.get(site);
    if (known !== undefined) return known || undefined;
    this.siteIcons.set(site, "");
    void this.backend
      .siteIcon(site)
      .catch(() => undefined)
      .then((url) => {
        if (!url) return;
        this.siteIcons.set(site, url);
        this.update(undefined, this.error);
      });
    return undefined;
  }

  /** Forget the icons and draw again, for when the host turns them on or off. */
  resetSiteIcons(): void {
    this.siteIcons.clear();
    this.draw();
  }

  // ---------------------------------------------------------------- seen

  /** An answer counts as read once it has been open for a moment in the window they are using. */
  private watchRead(): void {
    if (this.readTimer) clearTimeout(this.readTimer);
    this.readTimer = undefined;
    if (!this.backend.exchangesRead) return;
    const open = () => (document.visibilityState === "visible" && document.hasFocus() && this.sel ? this.snapshot?.exchanges?.find((x) => `said:${x.id}` === this.sel && isUnread(x)) : undefined);
    if (!open()) return;
    this.readTimer = setTimeout(() => {
      const x = open();
      if (!x) return;
      this.reading = this.sel;
      this.markRead([x.id]);
    }, SEEN_AFTER_MS);
  }

  /** Every answer there is, read or not looked at: the list starts over. */
  readAll(): void {
    this.reading = undefined;
    this.markRead((this.snapshot?.exchanges ?? []).filter(isUnread).map((x) => x.id));
  }

  private markRead(ids: string[]): void {
    const now = new Set(ids);
    // here at once; the next snapshot says the same
    if (this.snapshot?.exchanges) this.snapshot = { ...this.snapshot, exchanges: this.snapshot.exchanges.map((x) => (now.has(x.id) ? { ...x, read: true } : x)) };
    this.draw();
    void this.backend.exchangesRead!(ids).then(
      () => this.host.refresh(),
      (err) => this.host.notice(`Could not mark it read: ${said(err)}`),
    );
  }

  /**
   * A pull request on the human's turn that they have not seen is marked, and counts in the badge,
   * until it has been on screen for a moment in the window they are using.
   */
  private watchSeen(): void {
    this.watchRead();
    if (this.seenTimer) clearTimeout(this.seenTimer);
    this.seenTimer = undefined;
    if (!this.backend.prsSeen) return;
    const shown = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return [];
      const view = { h: window.innerHeight || document.documentElement.clientHeight, w: window.innerWidth || document.documentElement.clientWidth };
      const keys = [...this.root.querySelectorAll<HTMLElement>("[data-unseen]")]
        .filter((row) => {
          if (!row.getClientRects().length) return false;
          const r = row.getBoundingClientRect();
          return r.bottom > 0 && r.top < view.h && r.right > 0 && r.left < view.w;
        })
        .map((row) => row.dataset.unseen!);
      return [...new Set(keys)];
    };
    if (!shown().length) return;
    this.seenTimer = setTimeout(() => {
      this.seenTimer = undefined;
      const keys = shown();
      if (keys.length) void this.backend.prsSeen!(keys).then(() => this.host.refresh(), () => undefined);
    }, SEEN_AFTER_MS);
  }
}

const wait = (ms: number) => new Promise<void>((r) => (ms > 0 ? setTimeout(r, ms) : r()));

/** A row is a button, or holds one beside its other controls. */
function focusRow(row: HTMLElement | null): void {
  (row?.matches("button") ? row : row?.querySelector("button"))?.focus({ preventScroll: true });
}
