// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { layoutMedia } from "../src/gallery";
import { Panel, type PanelHost } from "../src/panel";
import { spanLabel } from "../src/timeline";
import type { Backend, Card, DeployView, Exchange, InboxThread, IssueView, NewsItem, PastQuery, PrView, Run, Snapshot } from "../src/types";
import { pastCards } from "../../../src/core/past.js";

/**
 * The panel as the human sees it: a snapshot goes in, and the lists, counts and buttons that
 * come out are checked in the DOM. Layout and color are left to the harness.
 */
// noon, so what happened an hour or two ago happened today at whatever hour the tests run
const NOW = new Date().setHours(12, 0, 0, 0);
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

function card(over: Partial<Card> & Pick<Card, "id" | "title">): Card {
  return { kind: "decide", project: "app", status: "open", openedAt: ago(5), answers: [], comments: [], ...over };
}

function run(over: Partial<Run> & Pick<Run, "id" | "title">): Run {
  return { runtime: "claude-code", kind: "session", project: "app", state: "working", lastActivity: ago(1), activity: [0, 1, 2], ...over };
}

function pr(over: Partial<PrView> & Pick<PrView, "number" | "title">): PrView {
  const n = over.number;
  return {
    key: `github.com/acme/app#${n}`,
    url: `https://github.com/acme/app/pull/${n}`,
    repo: "acme/app",
    state: "open",
    draft: false,
    waitingOn: "CI",
    since: ago(30),
    stalled: false,
    reviewRequested: false,
    mine: true,
    project: "app",
    ...over,
  } as PrView;
}

function issue(over: Partial<IssueView> & Pick<IssueView, "number" | "title">): IssueView {
  const n = over.number;
  return { key: `github.com/kim/game#${n}`, url: `https://github.com/kim/game/issues/${n}`, repo: "kim/game", assignedBy: "kim", assignedAt: ago(60 * 24 * 3), aside: false, ...over };
}

function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return { v: 1, generatedAt: new Date(NOW).toISOString(), projects: [], cards: [], runs: [], prs: [], ...over } as Snapshot;
}

let root: HTMLElement;
let backend: { [K in keyof Backend]: ReturnType<typeof vi.fn> };
let notices: string[];

function mount(s: Snapshot, extra: Partial<PanelHost> = {}): Panel {
  const p = new Panel(root, backend as unknown as Backend, {
    ...extra,
    renderMarkdown: (md, el) => {
      el.textContent = md;
    },
    icon: (el, name) => {
      el.dataset.icon = name;
    },
    notice: (m) => notices.push(m),
    refresh: extra.refresh ?? (() => {}),
  });
  p.update(s);
  return p;
}

const width = (px: number) => Object.defineProperty(root, "clientWidth", { configurable: true, value: px });
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel);
const $$ = <T extends HTMLElement = HTMLElement>(sel: string) => [...root.querySelectorAll<T>(sel)];
const texts = (sel: string) => $$(sel).map((e) => e.textContent);
/** the count beside a list's name */
const count = (view: string) => $(`[data-view="${view}"] .pw-count`)?.textContent;
const open = (view: string) => $(`[data-view="${view}"]`)!.click();
const row = (key: string) => $<HTMLButtonElement>(`.pw-list [data-key="${key}"]`);
const pick = (key: string) => row(key)!.click();
const detail = () => $(".pw-detail")!;
const button = (label: string, inside: ParentNode = root) => [...inside.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent!.startsWith(label) || b.getAttribute("aria-label") === label);
const key = (k: string, over: KeyboardEventInit = {}) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...over }));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  vi.setSystemTime(NOW);
  document.body.innerHTML = '<div id="panel"></div>';
  root = document.getElementById("panel")!;
  width(1400);
  // Node's own localStorage shadows the DOM's in this environment; the panel only needs these three
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
  });
  notices = [];
  backend = {
    snapshot: vi.fn(),
    answer: vi.fn(async () => {}),
    goto: vi.fn(async () => "Opened"),
    dismiss: vi.fn(async () => {}),
    lead: vi.fn(async () => {}),
    hideRun: vi.fn(async () => {}),
    open: vi.fn(),
    mediaUrl: vi.fn(async () => undefined),
    saveAttachment: vi.fn(async () => "/tmp/x.png"),
    droppedPath: vi.fn(() => undefined),
    targetMenu: vi.fn(),
    siteIcon: vi.fn(async () => undefined),
  };
});

describe("the inbox", () => {
  it("says nothing needs you when nothing does", () => {
    mount(snapshot());
    expect($("h1")?.textContent).toBe("Nothing needs you");
    expect(count("you")).toBe("0");
  });

  it("lists what needs the human, a block first, and keeps to-dos in their own list", () => {
    mount(
      snapshot({
        cards: [
          card({ id: "c1", title: "Pick a name?" }),
          card({ id: "c2", title: "Sign in to the store", kind: "block" }),
          card({ id: "c3", title: "Renew the domain", kind: "todo" }),
          card({ id: "c4", title: "Try the build", kind: "try", project: "game" }),
        ],
      }),
    );
    expect(count("you")).toBe("3");
    expect(count("todo")).toBe("1");
    expect(texts(".pw-list .pw-item-title")).toEqual(["Sign in to the store", "Pick a name?", "Try the build"]);
    expect(texts(".pw-list .pw-item-top b")).toEqual(["Do", "Answer", "Try"]);
    // the first one is open already
    expect(detail().textContent).toContain("Sign in to the store");
    open("todo");
    expect(texts(".pw-list .pw-item-title")).toEqual(["Renew the domain"]);
  });

  it("the lists are of every project, and a project is one list of everything it has", () => {
    mount(
      snapshot({
        cards: [card({ id: "c1", title: "A?" }), card({ id: "c2", title: "B?", project: "game" }), card({ id: "c3", title: "Call the office", kind: "todo", project: "game" })],
        prs: [pr({ number: 8, title: "In CI", waitingOn: "CI", project: "game" }), pr({ number: 9, title: "Another in CI", waitingOn: "CI" })],
        runs: [run({ id: "g1", title: "Marbles", project: "game" }), run({ id: "a1", title: "Ledger" })],
      }),
    );
    const counts = () => [count("you"), count("todo"), count("running"), count("waiting")];
    expect(counts()).toEqual(["2", "1", "2", "2"]);
    button("game", $(".pw-projects")!)!.click();
    // one entry is lit, and the counts above go on being of every project
    expect($$(".pw-side .is-on").map((e) => e.dataset.project)).toEqual(["game"]);
    expect(counts()).toEqual(["2", "1", "2", "2"]);
    expect($(".pw-listhead h2")!.textContent).toBe("game");
    expect(texts(".pw-list .pw-group-head")).toEqual(["For you", "To do", "Running", "Waiting on others"]);
    expect(texts(".pw-list .pw-item-title")).toEqual(["B?", "Call the office", "In CI"]);
    expect(texts(".pw-list .pw-run-name")).toEqual(["Marbles"]);
    // what needs the human opens on its own, and what runs is not told twice
    expect(detail().textContent).toContain("B?");
    expect($(".pw-rail")).toBeNull();
    open("you");
    expect($$(".pw-side .is-on").map((e) => e.dataset.view)).toEqual(["you"]);
    expect(texts(".pw-list .pw-item-title")).toEqual(["A?", "B?"]);
  });

  it("in a project a card its agent left says so on its row", () => {
    mount(snapshot({ cards: [card({ id: "c1", title: "Which sound?", project: "game", status: "answered", ownerEnded: true, session: "gone", openedAt: ago(400), answers: [{ seq: 1, by: "human", choice: 1, at: ago(300) }] })] }));
    button("game", $(".pw-projects")!)!.click();
    expect(texts(".pw-list .pw-item-top .pw-one")).toEqual(["Left by the agent"]);
  });

  it("answering in a project goes on to what is next in it", async () => {
    const mine = (id: string, title: string, more = {}) => card({ id, title, project: "game", ...more });
    mount(snapshot({ cards: [card({ id: "c0", title: "Elsewhere?" }), mine("c1", "First?", { options: ["Yes", "No"], openedAt: ago(9) }), mine("c2", "Then a chore", { kind: "todo" })] }));
    button("game", $(".pw-projects")!)!.click();
    expect(detail().textContent).toContain("First?");
    $<HTMLButtonElement>(".pw-option")!.click();
    await vi.waitFor(() => expect(row("card:c1")).toBeNull());
    expect(detail().textContent).toContain("Then a chore");
  });

  it("a click on an option sends that choice, and the next thing opens", async () => {
    mount(snapshot({ cards: [card({ id: "c1", title: "Ship?", options: ["Ship: to everyone", "Wait"], recommend: 1, openedAt: ago(9) }), card({ id: "c2", title: "Name?" })] }));
    const opts = $$<HTMLButtonElement>(".pw-option");
    expect(opts.map((o) => o.querySelector(".pw-option-text b")?.textContent)).toEqual(["Ship", "Wait"]);
    expect(opts[0]!.querySelector(".pw-option-text span")?.textContent).toBe("to everyone");
    expect(opts[0]!.classList.contains("is-recommended")).toBe(true);
    opts[1]!.click();
    await vi.waitFor(() => expect(backend.answer).toHaveBeenCalledWith("c1", { choice: 2 }));
    await vi.waitFor(() => expect(notices[0]).toContain("Sent to app"));
    // gone at once, before a snapshot says so
    expect(row("card:c1")).toBeNull();
    expect(detail().textContent).toContain("Name?");
  });

  it("the keyboard walks the list, arms a choice with its number and sends it with Enter", async () => {
    mount(snapshot({ cards: [card({ id: "c1", title: "One?", openedAt: ago(9) }), card({ id: "c2", title: "Two?", options: ["Yes", "No"] })] }));
    key("ArrowDown");
    expect(detail().textContent).toContain("Two?");
    key("2");
    expect($$(".pw-option")[1]!.classList.contains("is-armed")).toBe(true);
    expect(backend.answer).not.toHaveBeenCalled();
    key("Escape");
    expect($(".pw-option.is-armed")).toBeNull();
    key("2");
    key("Enter");
    await vi.waitFor(() => expect(backend.answer).toHaveBeenCalledWith("c2", { choice: 2 }));
  });

  const list = () => $(".pw-side .pw-nav .is-on[data-view]")?.dataset.view;
  const project = () => $(".pw-side .pw-projects .is-on")?.dataset.project;
  const two = () => snapshot({ cards: [card({ id: "c1", title: "One?", openedAt: ago(9) }), card({ id: "c2", title: "Two?", project: "game" })] });
  const focused = () => (document.activeElement as HTMLElement).dataset.view;

  it("the arrows walk the menu while it has the focus, projects too, and the list otherwise", () => {
    mount(two());
    $<HTMLElement>('[data-view="you"]')!.focus();
    key("ArrowUp");
    expect(list()).toBe("you");
    key("ArrowDown");
    expect([list(), focused()]).toEqual(["todo", "todo"]);
    const projects = $$(".pw-projects button").map((b) => b.dataset.project);
    for (let i = 0; i < 9 && !project(); i++) key("ArrowDown");
    expect(project()).toBe(projects[0]);
    key("ArrowDown");
    expect(project()).toBe(projects[1]);
    // to its rows and back, and out of the projects
    key("ArrowRight");
    key("ArrowLeft");
    expect((document.activeElement as HTMLElement).dataset.project).toBe(projects[1]);
    key("ArrowUp");
    key("ArrowUp");
    expect([project(), focused()]).toEqual([undefined, list()]);
    for (let i = 0; i < 9 && list() !== "you"; i++) key("ArrowUp");
    // into the list, and back to the menu
    key("ArrowRight");
    expect(document.activeElement?.closest(".pw-listcol")).toBeTruthy();
    const before = detail().textContent;
    key("ArrowDown");
    expect([list(), detail().textContent === before]).toEqual(["you", false]);
    expect(document.activeElement).toBe($(".pw-listcol [data-key].is-on"));
    key("ArrowLeft");
    expect(focused()).toBe("you");
  });

  it("Option and a number opens a list, also while an answer is being written, and from the board", () => {
    mount(two());
    const nth = (n: number, typed: string) => key(typed, { code: `Digit${n}`, altKey: true });
    const note = $<HTMLTextAreaElement>(".pw-note")!;
    note.focus();
    note.value = "half";
    note.dispatchEvent(new Event("input", { bubbles: true }));
    nth(3, "£");
    expect(list()).toBe("running");
    expect($('[data-view="running"]')!.title).toMatch(/3\)$/);
    nth(1, "¡");
    expect([list(), $<HTMLTextAreaElement>(".pw-note")!.value]).toEqual(["you", "half"]);
    // the arrows are the list's now
    key("ArrowDown");
    expect(list()).toBe("you");
    key("2", { metaKey: true });
    nth(5, "∞");
    expect([$(".pw-frame")!.classList.contains("is-inbox"), list()]).toEqual([true, "done"]);
    nth(9, "ª");
    expect(list()).toBe("done");
  });

  /** Give the parts of a card heights, as a page would: happy-dom lays nothing out. */
  function heights(of: Record<string, number>): () => void {
    const spies = (["offsetHeight", "clientHeight"] as const).map((k) =>
      vi.spyOn(HTMLElement.prototype, k, "get").mockImplementation(function (this: HTMLElement) {
        return Object.entries(of).find(([sel]) => this.matches(sel))?.[1] ?? 0;
      }),
    );
    return () => spies.forEach((x) => x.mockRestore());
  }
  const many = card({ id: "c1", title: "Which cut?", body: "Six of them", options: ["Dots: from the captain", "Panels", "Ribbons", "Burst", "Brush", "Triangles"], recommend: 1 });

  it("many choices fold to a line when they would crowd out the text, and open again", async () => {
    const undo = heights({ ".pw-detail": 700, ".pw-foot": 430, ".pw-choices-clip": 320, ".pw-foot .pw-options": 320, ".pw-head2": 90, ".pw-body > .pw-wrap": 500 });
    try {
      mount(snapshot({ cards: [many] }));
      const box = () => $(".pw-choices")!;
      const fold = () => $<HTMLButtonElement>(".pw-choices-fold")!;
      await vi.waitFor(() => expect(box().classList.contains("is-folded")).toBe(true));
      expect(fold().textContent).toContain("6 choices");
      expect(fold().textContent).toContain("Recommended: 1 Dots");
      expect(fold().getAttribute("aria-expanded")).toBe("false");
      fold().click();
      expect(box().classList.contains("is-folded")).toBe(false);
      fold().click();
      expect(box().classList.contains("is-folded")).toBe(true);
      // a number key opens them to show what it picked
      key("5");
      expect(box().classList.contains("is-folded")).toBe(false);
      expect($(".pw-option.is-armed b")?.textContent).toBe("Brush");
      key("Escape");
      expect(box().classList.contains("is-folded")).toBe(true);
    } finally {
      undo();
    }
  });

  it("choices stay open when all of the card fits beside them", async () => {
    const undo = heights({ ".pw-detail": 700, ".pw-foot": 430, ".pw-choices-clip": 320, ".pw-foot .pw-options": 320, ".pw-head2": 60, ".pw-body > .pw-wrap": 40 });
    try {
      mount(snapshot({ cards: [many] }));
      await vi.waitFor(() => expect($(".pw-choices-fold")?.getAttribute("aria-expanded")).toBe("true"));
      expect($(".pw-choices")!.classList.contains("is-folded")).toBe(false);
    } finally {
      undo();
    }
  });

  it("the one button answers with its own words when nothing is written, and with the note when something is", async () => {
    const p = mount(snapshot({ cards: [card({ id: "c1", title: "Try it", kind: "try" })] }));
    const send = () => $<HTMLButtonElement>(".pw-send")!;
    expect(send().textContent).toContain("Looks good");
    const note = $<HTMLTextAreaElement>(".pw-note")!;
    note.value = "The lid is late";
    note.dispatchEvent(new Event("input", { bubbles: true }));
    p.draw();
    expect(send().textContent).toMatch(/^Send/);
    note.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    await vi.waitFor(() => expect(backend.answer).toHaveBeenCalledWith("c1", { comment: "The lid is late" }));
  });

  it("an answer that could not be sent keeps the card and the note", async () => {
    backend.answer.mockRejectedValueOnce(new Error("disk full"));
    mount(snapshot({ cards: [card({ id: "c1", title: "Ship?", options: ["Ship"] })] }));
    $<HTMLButtonElement>(".pw-option")!.click();
    await vi.waitFor(() => expect(notices[0]).toContain("disk full"));
    expect(row("card:c1")).not.toBeNull();
    expect($<HTMLButtonElement>(".pw-option")!.disabled).toBe(false);
  });

  it("dismissing takes a second press", async () => {
    mount(snapshot({ cards: [card({ id: "c1", title: "Ship?" })] }));
    $<HTMLButtonElement>(".pw-dismiss")!.click();
    await tick(5);
    expect(backend.dismiss).not.toHaveBeenCalled();
    expect($(".pw-dismiss")!.textContent).toBe("Really dismiss?");
    $<HTMLButtonElement>(".pw-dismiss")!.click();
    await vi.waitFor(() => expect(backend.dismiss).toHaveBeenCalledWith("c1"));
  });

  it("what to look at goes through Markdown, a one-line numbered list broken into lines", () => {
    mount(snapshot({ cards: [card({ id: "c1", kind: "try", title: "Try build 139", look: "1) the camera 2) the hand 3) the pocket" })] }));
    expect($(".pw-look .pw-md")?.textContent).toBe("1) the camera\n2) the hand\n3) the pocket");
  });

  it("an approval shows what runs and what it sends", () => {
    mount(snapshot({ cards: [card({ id: "c1", title: "Merge #88?", action: "gh pr merge 88", preview: Array.from({ length: 14 }, (_, i) => `line ${i}`).join("\n"), options: ["Do it", "Don't"] })] }));
    expect($(".pw-action code")?.textContent).toBe("gh pr merge 88");
    expect($(".pw-preview")!.classList.contains("is-cut")).toBe(true);
    button("Show all", $(".pw-preview")!)!.click();
    expect($(".pw-preview")!.classList.contains("is-cut")).toBe(false);
  });

  it("pictures carry their captions and choices; a comparison is one cell with a tab for each", async () => {
    backend.mediaUrl.mockImplementation(async (f: string) => `blob:${f}`);
    const attach = ["/c/now.png", "/c/ring.png", "/c/outline.png", "/c/plain.png"];
    mount(
      snapshot({
        cards: [
          card({
            id: "c1",
            title: "Which halo?",
            options: ["Outline", "Ring removed"],
            attach,
            media: { captions: ["Now", "Ring removed", "Outline", null], options: [null, 2, 1, null], compare: [[0, 1, 2]], grid: 2 },
          }),
        ],
      }),
    );
    const media = $(".pw-media")!;
    expect(media.classList.contains("is-grid")).toBe(true);
    const cells = [...media.querySelectorAll<HTMLElement>(":scope > .pw-media-item")];
    // the comparison takes the place of its first picture; the plain one has no strip
    expect(cells.length).toBe(2);
    const tabs = [...cells[0]!.querySelectorAll<HTMLButtonElement>(".pw-media-tab")];
    expect(tabs.map((t) => t.textContent)).toEqual(["Now", "2Ring removed", "1Outline"]);
    expect(cells[1]!.querySelector(".pw-media-foot")).toBeNull();
    await vi.waitFor(() => expect(cells[0]!.querySelectorAll("img").length).toBe(3));
    const shown = () => [...cells[0]!.querySelectorAll("img")].findIndex((i) => !i.hidden);
    expect(shown()).toBe(0);
    tabs[2]!.click();
    expect(shown()).toBe(2);
    // pointing at a choice lights its pictures and flips the comparison to it, and back after
    tabs[0]!.click();
    const opts = $$<HTMLButtonElement>(".pw-option");
    opts[1]!.dispatchEvent(new Event("mouseenter"));
    expect(shown()).toBe(1);
    expect(cells[0]!.classList.contains("is-lit")).toBe(true);
    expect(cells[1]!.classList.contains("is-dim")).toBe(true);
    opts[1]!.dispatchEvent(new Event("mouseleave"));
    expect(shown()).toBe(0);
    expect(cells[1]!.classList.contains("is-dim")).toBe(false);

    // the comparison opens all at once in the viewer; a lone picture has no such button
    expect(cells[1]!.querySelector(".pw-media-compare")).toBeNull();
    cells[0]!.querySelector<HTMLButtonElement>(".pw-media-compare")!.click();
    const viewer = document.querySelector(".pw-viewer")!;
    expect([...viewer.querySelectorAll(".pw-cmp.is-side .pw-cmp-label")].map((l) => l.textContent)).toEqual(["Now", "2 · Ring removed", "1 · Outline"]);
    key("Escape");
  });

  it("when each choice has a picture of its own, the choices are the pictures", async () => {
    backend.mediaUrl.mockImplementation(async (f: string) => `blob:${f}`);
    mount(snapshot({ cards: [card({ id: "c1", title: "Ending?", options: ["Side", "Top", "Neither"], attach: ["/c/side.png", "/c/top.png"], media: { captions: ["Side tank", "Top box"], options: [1, 2] } })] }));
    const pictures = $$(".pw-picture");
    expect(pictures.map((c) => c.querySelector(".pw-option-text b")?.textContent)).toEqual(["Side", "Top"]);
    // the choice with no picture is still there
    expect(texts(".pw-option .pw-option-text b")).toEqual(["Side", "Top", "Neither"]);
    await vi.waitFor(() => expect(pictures[1]!.querySelector("img")?.src).toBe("blob:/c/top.png"));
    // each picture says it can be seen larger, apart from the button that answers
    expect(texts(".pw-picture-frame")).toEqual(["View larger", "View larger"]);
    // the picture opens large; the words answer
    pictures[1]!.querySelector<HTMLButtonElement>(".pw-picture-frame")!.click();
    expect(document.querySelector(".pw-viewer")).not.toBeNull();
    expect(backend.answer).not.toHaveBeenCalled();
    key("Escape");
    pictures[1]!.querySelector<HTMLButtonElement>(".pw-option")!.click();
    await vi.waitFor(() => expect(backend.answer).toHaveBeenCalledWith("c1", { choice: 2 }));
  });

  it("the pictures to pick from come before the others, and the viewer goes through them all", async () => {
    backend.mediaUrl.mockImplementation(async (f: string) => `blob:${f}`);
    mount(snapshot({ cards: [card({ id: "c1", title: "Edge?", options: ["Plain", "None"], attach: ["/c/plain.png", "/c/none.png", "/c/before.png"], media: { captions: ["Plain", "None", "Before"], options: [1, 2, null] } })] }));
    await vi.waitFor(() => expect($$(".pw-picture img")).toHaveLength(2));
    await vi.waitFor(() => expect($<HTMLImageElement>(".pw-media-img")!.src).toBe("blob:/c/before.png"));
    const before = $<HTMLImageElement>(".pw-media-img")!;
    expect($(".pw-pictures")!.compareDocumentPosition(before) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // one that closes stays for a moment while it fades
    const said = () => [...document.querySelectorAll(".pw-viewer-caption")].at(-1)!.textContent;
    $<HTMLButtonElement>(".pw-picture-frame")!.click();
    expect(said()).toContain("1 / 3");
    key("Escape");
    before.click();
    expect(said()).toContain("Before");
    expect(said()).toContain("3 / 3");
    key("Escape");
    expect(backend.answer).not.toHaveBeenCalled();
  });

  it("a file the card names says whether it is on its way or stays on the machine that asked", () => {
    const shared = "/Users/me/agent-sync/parawatch/attachments/a.png";
    const pc = "E:\\dev\\game\\run.cmd";
    mount(snapshot({ cards: [card({ id: "pc-c1", kind: "try", title: "Try it", dev: "pc", open: [pc], attach: [shared], missing: [pc, shared], away: [pc] })] }));
    expect(texts(".pw-ref.is-missing")).toEqual(["run.cmd · on pc", "a.png · not on this machine yet"]);
    $<HTMLButtonElement>(".pw-ref.is-missing")!.click();
    expect(notices.at(-1)).toMatch(/only on pc/);
  });

  it("a picture that arrives after the card is drawn shows once it is here", async () => {
    backend.mediaUrl.mockImplementation(async (f: string) => `blob:${f}`);
    const f = "/Users/me/agent-sync/shared/game/after.png";
    const p = mount(snapshot({ cards: [card({ id: "pc-c2", kind: "try", title: "Better?", dev: "pc", attach: [f], missing: [f] })] }));
    expect($(".pw-ref.is-missing")?.textContent).toBe("after.png · not on this machine yet");
    p.update(snapshot({ cards: [card({ id: "pc-c2", kind: "try", title: "Better?", dev: "pc", attach: [f] })] }));
    expect($(".pw-ref.is-missing")).toBeNull();
    await vi.waitFor(() => expect($<HTMLImageElement>(".pw-media-img")?.src).toBe(`blob:${f}`));
  });

  it("answered cards wait on the agent; one no session gets needs the human to pick a lead", async () => {
    const answered = { status: "answered" as const, answers: [{ seq: 2, at: ago(1), by: "human", choice: 1 }], options: ["Yes"] };
    mount(
      snapshot({
        cards: [card({ id: "c1", title: "Mine?", session: "s-work", ...answered }), card({ id: "c2", title: "Loose?", project: "tools", unrouted: true, ...answered })],
        runs: [run({ id: "s-docs", title: "Docs cleanup", project: "tools", state: "idle" }), run({ id: "s-work", title: "Work" })],
      }),
    );
    expect(texts(".pw-list .pw-item-title")).toEqual(["Loose?"]);
    expect($(".pw-lead")?.textContent).toContain("No session gets your answer");
    expect($(".pw-lead-row .pw-one")?.textContent).toBe("Docs cleanup");
    button("Make lead")!.click();
    await vi.waitFor(() => expect(backend.lead).toHaveBeenCalledWith("tools", "s-docs"));
    open("waiting");
    pick("card:c1");
    expect($(".pw-outcome")?.textContent).toContain("Yes");
    expect($(".pw-delivery")?.textContent).toContain("next turn");
  });

  it("a card with its agent waits under it, with the agent's latest note, and leaves the inbox", () => {
    const c = card({ id: "c1", title: "Which look?", session: "s-work", status: "answered", options: ["Ears", "Helmet"], answers: [{ seq: 2, at: ago(9), by: "human", comment: "no ears" }], comments: [{ seq: 3, at: ago(5), by: "agent", text: "Drawing it now" }] });
    mount(snapshot({ cards: [c], runs: [run({ id: "s-work", title: "Work" })] }));
    expect(texts(".pw-list .pw-item-title")).toEqual([]);
    open("waiting");
    expect($(".pw-group-head")?.textContent).toContain("With the agent");
    expect($(".pw-list .pw-item")?.textContent).toContain("Drawing it now");
    pick("card:c1");
    // it has answered, so it has the answer
    expect($(".pw-delivery")).toBeNull();
  });

  it("a card put back says which round it is, starts with what was said, and folds what it was", async () => {
    backend.mediaUrl.mockImplementation(async (f: string) => `blob:${f}`);
    const c = card({
      id: "c1",
      title: "Which look?",
      options: ["Use it", "Not yet"],
      attach: ["/c/new.png"],
      againAt: ago(2),
      comments: [{ seq: 4, at: ago(2), by: "agent", text: "The ears are gone" }],
      rounds: [{ title: "Which look?", options: ["Ears: big ones", "Helmet"], attach: ["/c/old.png"], at: ago(60), answers: [{ seq: 2, at: ago(30), by: "human", choice: 1, comment: "but smaller" }], comments: [{ seq: 3, at: ago(20), by: "agent", text: "On it" }] }],
    });
    mount(snapshot({ cards: [c] }));
    expect($(".pw-round-n")?.textContent).toBe("Round 2");
    expect($(".pw-list .pw-item")?.textContent).toContain("round 2");
    expect($$(".pw-talk > div").map((e) => [e.className, e.textContent])).toEqual([
      ["is-human", "1  Ears\nbut smaller"],
      ["is-agent", "The ears are gone"],
    ]);
    await vi.waitFor(() => expect($$<HTMLImageElement>(".pw-media-img").map((i) => i.src)).toEqual(["blob:/c/new.png"]));
    $(".pw-round-head")!.click();
    await vi.waitFor(() => expect($<HTMLImageElement>(".pw-round .pw-media-img")?.src).toBe("blob:/c/old.png"));
    expect($(".pw-round-options .is-chosen")?.textContent).toBe("Ears");
    expect($(".pw-round .pw-talk")?.textContent).toContain("On it");
  });

  it("the running column folds to a strip and stays folded", () => {
    width(1600);
    const s = snapshot({ cards: [card({ id: "c1", title: "A?" })], runs: [run({ id: "s-work", title: "Work" })] });
    mount(s);
    expect($(".pw-rail h2")?.textContent).toBe("Running");
    $('[aria-label="Fold the running column"]')!.click();
    expect($(".pw-rail h2")).toBeNull();
    expect($(".pw-frame")?.classList.contains("is-rail-folded")).toBe(true);
    expect($$(".pw-rail .pw-dot").length).toBe(1);
    mount(s);
    expect($(".pw-rail h2")).toBeNull();
    $('[aria-label="Show what is running"]')!.click();
    expect($(".pw-rail h2")?.textContent).toBe("Running");
  });

  it("right click on a card's comparison is about the picture shown, and offers to copy it with its name", async () => {
    backend.mediaUrl.mockImplementation(async (f: string) => `blob:${f}`);
    backend.copyImage = vi.fn(async () => {});
    mount(snapshot({ cards: [card({ id: "c1", title: "Which?", attach: ["/c/a.png", "/c/b.png"], media: { captions: ["Before", "After"], compare: [[0, 1]] } })] }));
    await vi.waitFor(() => expect($$<HTMLImageElement>(".pw-media-img")[1]?.src).toBe("blob:/c/b.png"));
    const click = () => $(".pw-compare")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    click();
    // not loaded yet: the file's menu, nothing to copy
    expect(backend.targetMenu).toHaveBeenLastCalledWith("/c/a.png", undefined);
    $$(".pw-media-tab")[1]!.click();
    for (const i of $$<HTMLImageElement>(".pw-media-img")) {
      Object.defineProperties(i, { naturalWidth: { value: 800 }, naturalHeight: { value: 600 }, clientWidth: { value: 400 } });
    }
    click();
    expect(backend.targetMenu).toHaveBeenLastCalledWith("/c/b.png", { label: "Copy Image", run: expect.any(Function) });
  });

  it("done today is what ended today, all of it", () => {
    const now = new Date();
    const at = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
    const many = Array.from({ length: 30 }, (_, i) => card({ id: `d${i}`, title: `Done ${i}?`, status: "closed", closedAt: now.toISOString() }));
    mount(snapshot({ cards: [...many, card({ id: "old", title: "Two days ago?", status: "closed", closedAt: at(48) })] }));
    expect(count("done")).toBe("30");
    open("done");
    expect(row("card:old")).toBeNull();
    // closed without a word from the human
    expect($(".pw-list .pw-item-top b")?.textContent).toBe("Closed");
  });

  describe("past cards", () => {
    const answered = (over: Partial<Card> & Pick<Card, "id" | "title">) => card({ status: "closed", ...over });
    const day = (n: number) => new Date(new Date().setHours(12, 0, 0, 0) - n * 86_400_000).toISOString();
    const all = [
      answered({ id: "p1", title: "Which ending?", project: "game", options: ["Top box: full", "Side box"], closedAt: day(1), answers: [{ seq: 1, at: day(1), by: "human", choice: 1, comment: "to the rim" }] }),
      answered({ id: "p2", title: "Sign in?", closedAt: day(1), dismissed: true }),
      answered({ id: "p3", title: "Old name?", closedAt: "2020-03-04T12:00:00Z" }),
    ];
    const ask = () => (backend.past = vi.fn(async (q: PastQuery) => pastCards(all, q)));

    it("lists them by day with what was answered, and opens one", async () => {
      ask();
      mount(snapshot());
      open("past");
      expect($(".pw-list")?.textContent).toContain("Loading");
      await vi.waitFor(() => expect($$(".pw-list .pw-item")).toHaveLength(3));
      expect(texts(".pw-group-head")).toEqual(["Yesterday", "Wed, Mar 4, 2020"]);
      expect(row("card:p1")?.querySelector(".pw-item-sub")?.textContent).toBe("Top box · to the rim");
      expect(texts(".pw-list .pw-item-top b")).toEqual(["Answered", "Dismissed", "Closed"]);
      pick("card:p1");
      expect(detail().textContent).toContain("Which ending?");
      expect(detail().textContent).toContain("to the rim");
    });

    it("searches once the typing stops, keeps the open card, and says when nothing has the words", async () => {
      const past = ask();
      mount(snapshot());
      open("past");
      await vi.waitFor(() => expect($$(".pw-list .pw-item")).toHaveLength(3));
      pick("card:p2");
      const type = (text: string) => {
        const f = $<HTMLInputElement>(".pw-find input")!;
        f.value = text;
        f.dispatchEvent(new Event("input", { bubbles: true }));
      };
      past.mockClear();
      type("r");
      type("rim");
      await vi.waitFor(() => expect(texts(".pw-list .pw-item-title")).toEqual(["Which ending?"]));
      expect(past).toHaveBeenCalledTimes(1);
      expect(detail().textContent).toContain("Sign in?");
      type("nowhere");
      await vi.waitFor(() => expect($(".pw-nothing")?.textContent).toBe("No card with “nowhere”"));
    });

    it("has a card from the moment it is answered, above the closed ones, and in a search", async () => {
      ask();
      const said = (id: string, title: string, over: Partial<Card> = {}) => card({ id, title, status: "answered", session: "s1", openedAt: ago(9), options: ["Gold", "Blue"], answers: [{ seq: 5, at: ago(1), by: "human", choice: 1 }], ...over });
      const flag = said("f1", "Wave the flag?");
      const s = (cards: Card[]) => snapshot({ runs: [run({ id: "s1", title: "Flags" })], cards });
      const p = mount(s([card({ id: "f0", title: "Still asked?" }), flag, said("f2", "No one has it?", { unrouted: true }), said("f3", "Long left?", { session: "gone", openedAt: ago(20 * 1440), answers: [{ seq: 5, at: ago(15 * 1440), by: "human", choice: 2 }] })]));
      open("past");
      // there before the closed ones are read
      expect(row("card:f1")?.querySelector(".pw-item-sub")?.textContent).toBe("Gold");
      await vi.waitFor(() => expect(row("card:p1")).toBeTruthy());
      expect(texts(".pw-group-head")).toEqual(["With the agent", "Not closed yet", "Left long ago1", "Yesterday", "Wed, Mar 4, 2020"]);
      expect(row("card:f0")).toBeNull();
      expect(row("card:f3")).toBeNull();
      expect($(".pw-pasthead .pw-mid")?.textContent).toBe("6");
      expect(texts(".pw-find option")).toEqual(["Every project", "app (5)", "game (1)"]);
      const f = $<HTMLInputElement>(".pw-find input")!;
      const type = (text: string) => {
        f.value = text;
        f.dispatchEvent(new Event("input", { bubbles: true }));
      };
      type("LONG");
      await vi.waitFor(() => expect(texts(".pw-list .pw-item-title")).toEqual(["Long left?"]));
      type("flag");
      await vi.waitFor(() => expect(texts(".pw-list .pw-item-title")).toEqual(["Wave the flag?"]));
      // the agent closes it: one row, under the day
      const shut = { ...flag, status: "closed" as const, closedAt: new Date().toISOString() };
      all.push(shut);
      p.update(s([shut]));
      await vi.waitFor(() => expect(texts(".pw-group-head")).toEqual(["Today"]));
      expect(texts(".pw-list .pw-item-title")).toEqual(["Wave the flag?"]);
      all.pop();
    });

    it("keeps to a project", async () => {
      const past = ask();
      mount(snapshot());
      open("past");
      await vi.waitFor(() => expect(texts(".pw-find option")).toEqual(["Every project", "app (2)", "game (1)"]));
      const s = $<HTMLSelectElement>(".pw-find select")!;
      s.value = "game";
      s.dispatchEvent(new Event("change", { bubbles: true }));
      await vi.waitFor(() => expect(texts(".pw-list .pw-item-title")).toEqual(["Which ending?"]));
      await vi.waitFor(() => expect(past).toHaveBeenLastCalledWith({ text: "", project: "game", limit: 100 }));
    });

    it("brings older ones on asking, and a card a link names", async () => {
      const many = Array.from({ length: 150 }, (_, i) => answered({ id: `m${i}`, title: `Card ${i}?`, closedAt: day(i + 1) }));
      backend.past = vi.fn(async (q: PastQuery) => pastCards(many, q));
      const p = mount(snapshot());
      open("past");
      await vi.waitFor(() => expect($(".pw-older")?.textContent).toBe("50 older"));
      $(".pw-older")!.click();
      await vi.waitFor(() => expect($$(".pw-list .pw-item")).toHaveLength(150));
      expect($(".pw-older")).toBeNull();
      open("you");
      p.focusCard("m149");
      await vi.waitFor(() => expect(detail().textContent).toContain("Card 149?"));
    });

    it("is reached from Done on a phone", async () => {
      ask();
      width(380);
      mount(snapshot());
      expect($('[data-view="past"]')).toBeNull();
      open("done");
      button("Past cards")!.click();
      await vi.waitFor(() => expect($$(".pw-list .pw-item")).toHaveLength(3));
      expect($('[data-view="done"]')?.getAttribute("aria-current")).toBe("page");
    });

    it("has no entry where the host cannot look them up", () => {
      mount(snapshot());
      expect($('[data-view="past"]')).toBeNull();
    });
  });

  it("a card its agent left comes back to be answered again or dismissed; one from long ago is folded", () => {
    const gone = (id: string, days: number) => card({ id, title: id, openedAt: ago((days + 1) * 1440), session: `gone-${id}`, status: "answered", options: ["Ears", "Helmet"], answers: [{ seq: 2, at: ago(days * 1440), by: "human", choice: 1 }] });
    mount(snapshot({ cards: [gone("c1", 2), gone("c2", 20)] }));
    expect(texts(".pw-list .pw-item-title")).toEqual(["c1"]);
    expect($(".pw-delivery")?.textContent).toContain("The agent stopped");
    expect(button("Dismiss")).toBeTruthy();
    expect($(".pw-outcome")?.textContent).toContain("Ears");
  });

  it("an open card no session will get says so, with a way to pick a lead", () => {
    mount(snapshot({ cards: [card({ id: "c1", title: "Loose?", unrouted: true })] }));
    expect($(".pw-lead")?.textContent).toContain("No session gets an answer");
    expect($(".pw-lead")?.textContent).toContain("parawatch claim -p app --role lead");
  });

  it("pull requests: reviews asked of you need you, the rest wait on others, stuck ones first", () => {
    mount(
      snapshot({
        prs: [
          pr({ number: 1, title: "Pricing copy", reviewRequested: true, mine: false, waitingOn: "review" }),
          pr({ number: 2, title: "Fast export", waitingOn: "CI failed" }),
          pr({ number: 3, title: "Settings", waitingOn: "review", stalled: true, since: ago(26 * 60) }),
        ],
      }),
    );
    expect(texts(".pw-list .pw-item-title")).toEqual(["Pricing copy"]);
    expect(count("waiting")).toBe("2");
    open("waiting");
    expect(texts(".pw-list .pw-item-title")).toEqual(["Settings", "Fast export"]);
    expect(texts(".pw-list .pw-group-head")).toEqual(["Stuck", "Pull requests"]);
    pick("pr:github.com/acme/app#2");
    button("Open on GitHub")!.click();
    expect(backend.open).toHaveBeenCalledWith("https://github.com/acme/app/pull/2");
  });

  it("a session that asked in chat, or waits on a permission prompt, needs the human too", () => {
    mount(
      snapshot({
        runs: [
          run({ id: "s1", title: "Spill review", state: "idle", asks: { text: "Use the corner shop first?", via: "text" } }),
          run({ id: "s2", title: "Ticket 2207", state: "waiting", asks: { text: "Bash: move the file", via: "permission", blocked: true } }),
        ],
      }),
    );
    // held by the prompt: nothing else moves there, so it is first
    expect(texts(".pw-list .pw-item-top b")).toEqual(["Allow", "Reply"]);
    pick("run:s1");
    expect($(".pw-asked")?.textContent).toContain("Use the corner shop first?");
    button("Answer in the session")!.click();
    expect(backend.goto).toHaveBeenCalledWith("s1");
  });

  it("running sessions stand beside the lists by project, stopped ones apart", () => {
    mount(
      snapshot({
        cards: [card({ id: "c1", title: "A?" })],
        runs: [
          run({ id: "a1", title: "App Director", role: "lead" }),
          run({ id: "a2", title: "Settings screen", state: "stalled" }),
          run({ id: "g1", title: "Shake test", project: "game" }),
          run({ id: "o1", title: "Notes", project: undefined, state: "idle" }),
        ],
      }),
    );
    expect(texts(".pw-rail h3")).toEqual(["app", "game"]);
    expect($('.pw-rail [data-key="run:a2"]')!.classList.contains("is-bad")).toBe(true);
    expect($(".pw-rail")!.textContent).not.toContain("Notes");
    $('.pw-rail [aria-expanded="false"]')!.click();
    expect($(".pw-rail")!.textContent).toContain("Notes");
    // the running list has them itself, with the timeline to read
    open("running");
    expect($(".pw-rail")).toBeNull();
    expect(texts(".pw-timeline h2")).toContain("No project");
  });

  it("a GitHub reader that fails is shown, since pull request news stops for everyone", () => {
    mount(snapshot({ github: { enabled: true, failing: true, fetchedAt: ago(70), failedBy: "the desktop app", error: "gh not found" } } as Partial<Snapshot>));
    expect($(".pw-trouble b")?.textContent).toBe("GitHub is not being read");
    expect($(".pw-trouble")?.textContent).toContain("The desktop app failed: gh not found");
  });

  it("GitHub out of reach is told apart from a signed-out gh", () => {
    mount(snapshot({ github: { enabled: true, failing: true, unreachable: true, fetchedAt: ago(70), failedBy: "the desktop app", error: "could not reach github.com: no such host" } } as Partial<Snapshot>));
    expect($(".pw-trouble")?.classList.contains("is-offline")).toBe(true);
    expect($(".pw-trouble b")?.textContent).toBe("GitHub could not be reached");
    expect($(".pw-trouble")?.textContent).toContain("could not reach github.com");
  });

  it("a command line that does not answer says so, with and without a snapshot to show", () => {
    const p = mount(snapshot());
    p.update(undefined, "spawn parawatch ENOENT");
    expect($(".pw-trouble")?.textContent).toContain("spawn parawatch ENOENT");
    expect($("h1")).not.toBeNull();
    document.body.innerHTML = '<div id="panel"></div>';
    root = document.getElementById("panel")!;
    mount(undefined as unknown as Snapshot).update(undefined, "spawn parawatch ENOENT");
    expect($(".pw-trouble b")?.textContent).toBe("parawatch did not answer");
  });

  it("a group the human opened stays open across redraws", () => {
    const s = snapshot({ issues: [issue({ number: 1, title: "Aside", aside: true }), issue({ number: 2, title: "Here" })] });
    const p = mount(s);
    open("todo");
    const tucked = () => $<HTMLButtonElement>('[data-sec="Set aside"] > .pw-group-head')!;
    expect(row("issue:github.com/kim/game#1")).toBeNull();
    tucked().click();
    expect(row("issue:github.com/kim/game#1")).not.toBeNull();
    p.update({ ...s, issues: [...s.issues!, issue({ number: 3, title: "Another", aside: true })] });
    expect(row("issue:github.com/kim/game#3")).not.toBeNull();
    tucked().click();
    expect(row("issue:github.com/kim/game#1")).toBeNull();
  });
});

describe("the two layouts", () => {
  const busy = () =>
    snapshot({
      runs: [run({ id: "a1", title: "App Director", state: "waiting" }), run({ id: "a2", title: "Settings screen", state: "stalled" })],
      cards: [card({ id: "c1", title: "Ship?", session: "a1", options: ["Ship"] })],
      prs: [pr({ number: 3, title: "In review", waitingOn: "review" })],
    });

  it("one switch goes between them, by hand or by key, remembered", () => {
    mount(busy());
    expect($(".pw-frame")!.classList.contains("is-inbox")).toBe(true);
    button("Board")!.click();
    expect($(".pw-frame")!.classList.contains("is-board")).toBe(true);
    expect(window.localStorage.getItem("parawatch:layout")).toBe("board");
    key("1", { metaKey: true });
    expect($(".pw-frame")!.classList.contains("is-inbox")).toBe(true);
    key("2", { metaKey: true });
    mount(busy());
    expect($(".pw-frame")!.classList.contains("is-board")).toBe(true);
  });

  it("the board has a line per project: what needs the human, runs, waits on others, is done", () => {
    window.localStorage.setItem("parawatch:layout", "board");
    mount(busy());
    expect($("h1")?.textContent).toBe("1 thing needs you");
    const line = $('[data-project="app"]')!;
    const col = (c: string) => [...line.querySelectorAll(`[data-col="${c}"] .pw-tile-title`)].map((e) => e.textContent);
    expect(col("you")).toEqual(["Ship?"]);
    expect(col("running").sort()).toEqual(["App Director", "Settings screen"]);
    expect(col("waiting")).toEqual(["In review"]);
  });

  it("the board shows to-dos under what needs the human, counted apart, and its number opens their list", () => {
    window.localStorage.setItem("parawatch:layout", "board");
    const s = busy();
    mount({
      ...s,
      cards: [...s.cards, card({ id: "c2", title: "Renew the domain", kind: "todo" }), card({ id: "c3", title: "Call the office", kind: "todo", project: "shop" })],
      issues: [issue({ number: 5, title: "Fix it", project: "app" }), issue({ number: 6, title: "Not now", project: "app", aside: true })],
    });
    expect($("h1")?.textContent).toBe("1 thing needs you");
    const col = (project: string) => texts(`[data-project="${project}"] [data-col="you"] .pw-tile-title`);
    expect(col("app")).toEqual(["Ship?", "Renew the domain", "Fix it"]);
    // a project with nothing but a to-do has a line of its own
    expect(col("shop")).toEqual(["Call the office"]);
    expect(texts(".pw-tile.in-todo b")).toEqual(["To do", "Assigned", "To do"]);
    $('[data-key="card:c3"]')!.click();
    expect(detail().textContent).toContain("Call the office");
    key("Escape");
    expect($(".pw-todos")?.textContent).toBe("3 to do");
    $(".pw-todos")!.click();
    expect($(".pw-frame")!.classList.contains("is-inbox")).toBe(true);
    expect(texts(".pw-list .pw-item-title")).toEqual(["Renew the domain", "Call the office", "Fix it"]);
  });

  it("a project with nothing but to-dos shows them", () => {
    window.localStorage.setItem("parawatch:layout", "board");
    mount(snapshot({ cards: [card({ id: "c3", title: "Call the office", kind: "todo", project: "shop" })] }));
    $('[data-project="shop"] .pw-boardname')!.click();
    expect(texts(".pw-list .pw-item-title")).toEqual(["Call the office"]);
  });

  it("a tile opens over the board, answers there, and Esc puts it back", async () => {
    window.localStorage.setItem("parawatch:layout", "board");
    mount(busy());
    $(".pw-tile.in-you")!.click();
    expect(detail().textContent).toContain("Ship?");
    key("Escape");
    expect($(".pw-detail")).toBeNull();
    $(".pw-tile.in-you")!.click();
    $<HTMLButtonElement>(".pw-option")!.click();
    await vi.waitFor(() => expect(backend.answer).toHaveBeenCalledWith("c1", { choice: 1 }));
    await vi.waitFor(() => expect($(".pw-detail")).toBeNull());
    expect($("h1")?.textContent).toBe("Nothing needs you");
  });

  it("a project's name on the board opens it in the inbox", () => {
    window.localStorage.setItem("parawatch:layout", "board");
    mount(busy());
    $(".pw-boardname")!.click();
    expect($(".pw-frame")!.classList.contains("is-inbox")).toBe(true);
    expect($(".pw-listhead h2")?.textContent).toBe("app");
    expect(texts(".pw-list .pw-group-head").slice(0, 2)).toEqual(["For you", "Running"]);
  });

  it("a narrow window shows one thing at a time: the list, then what was pressed, with a way back", () => {
    width(420);
    mount(busy());
    expect($(".pw-detail")).toBeNull();
    pick("card:c1");
    expect(detail().textContent).toContain("Ship?");
    expect($(".pw-list")).toBeNull();
    $(".pw-back")!.click();
    expect($(".pw-list")).not.toBeNull();
    expect($(".pw-detail")).toBeNull();
    // a project, from the board, with a way back to all
    key("2", { metaKey: true });
    $(".pw-boardname")!.click();
    expect($(".pw-listhead h2")!.textContent).toBe("app");
    button("Show every project")!.click();
    expect([$(".pw-listhead"), $('[data-view="you"]')!.classList.contains("is-on")]).toEqual([null, true]);
  });
});

describe("opening a session", () => {
  const runs = [
    run({ id: "here", title: "Here" }),
    run({ id: "sub", title: "Its subagent", kind: "subagent", parent: "here" }),
    run({ id: "pc", title: "Spill Director", device: "winpc", remote: "https://claude.ai/code/session_01ABC" }),
    run({ id: "pc-sub", title: "206 bottle shop", kind: "subagent", parent: "pc", device: "winpc" }),
    run({ id: "pc-bare", title: "No remote", device: "winpc" }),
    run({ id: "job", title: "Bench", kind: "declared", runtime: "declared" }),
  ];

  it("opens a session here, one elsewhere only with a Remote Control link, and a subagent through its session", () => {
    const p = mount(snapshot({ runs }));
    const can = Object.fromEntries(
      runs.map((r) => {
        p.focusTarget(`run:${r.id}`);
        return [r.title, !!button("Open session", detail())];
      }),
    );
    expect(can).toEqual({ Here: true, "Its subagent": true, "Spill Director": true, "206 bottle shop": true, "No remote": false, Bench: false });
    p.focusTarget("run:pc-sub");
    const go = button("Open session", detail())!;
    expect(go.title).toBe("Open Spill Director, the session it works under, on winpc, through Remote Control");
    go.click();
    expect(backend.goto).toHaveBeenCalledWith("pc-sub");
  });

  it("the running column opens one with its arrow, or a double click", () => {
    mount(snapshot({ cards: [card({ id: "c1", title: "A?" })], runs }));
    $('.pw-rail [data-key="run:here"] .pw-run-go')!.click();
    expect(backend.goto).toHaveBeenLastCalledWith("here");
    expect($('.pw-rail [data-key="run:pc-bare"] .pw-run-go')).toBeNull();
    $('.pw-rail [data-key="run:pc"] .pw-run-main')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(backend.goto).toHaveBeenLastCalledWith("pc");
  });

  it("a card asked on another machine opens its session there through Remote Control, and only then", async () => {
    mount(
      snapshot({
        devices: { me: "mac", others: ["winpc"] },
        cards: [
          card({ id: "winpc-c1", title: "Why the tower falls", dev: "winpc", session: "pc", from: "Spill Director", openedAt: ago(9) }),
          card({ id: "winpc-c2", title: "No link", dev: "winpc", session: "pc-bare", from: "No remote" }),
        ],
        runs,
      } as Partial<Snapshot>),
    );
    const link = $("a.pw-owner")!;
    expect(link.textContent).toBe("Spill Director on winpc");
    expect(link.title).toContain("through Remote Control");
    link.click();
    expect(backend.goto).toHaveBeenCalledWith("winpc-c1");
    await tick();
    expect(notices.at(-1)).toContain("A line about winpc-c1 is on your clipboard");
    pick("card:winpc-c2");
    expect($("a.pw-owner")).toBeNull();
    expect($(".pw-crumb")!.textContent).toContain("No remote on winpc");
  });

  it("shows a session's name and the work it claimed, either one, or both", () => {
    const director = run({ id: "pc", title: "Model and launch", name: "Spill Director", work: "Model and launch", device: "winpc", role: "lead" });
    const p = mount(snapshot({ runs: [director] }));
    p.focusTarget("run:pc");
    const shown = () => [$("h1 .pw-name-main")?.textContent ?? $("h1")!.textContent, $("h1 .pw-name-work")?.textContent];
    expect(shown()).toEqual(["Spill Director", "Model and launch"]);
    p.setRunTitles("name");
    expect(shown()).toEqual(["Spill Director", undefined]);
    p.setRunTitles("work");
    expect(shown()).toEqual(["Model and launch", undefined]);
  });

  it("the timeline reaches back as far as the human picks on its axis, remembered", () => {
    const one = [run({ id: "r1", title: "Long job", activity: [0, 1, 100, 101, 300] })];
    mount(snapshot({ runs: one }));
    open("running");
    const pickSpan = () => $<HTMLSelectElement>(".pw-axis select")!;
    expect(pickSpan().value).toBe("60");
    expect($$(".pw-lane i")).toHaveLength(1);
    pickSpan().value = "360";
    pickSpan().dispatchEvent(new Event("change"));
    expect($$(".pw-lane i")).toHaveLength(3);
    expect(texts(".pw-ticks i")).toEqual(["−6h", "−3h", "now"]);
    mount(snapshot({ runs: one }));
    open("running");
    expect(pickSpan().value).toBe("360");
    expect(spanLabel(30)).toBe("30m");
    expect(spanLabel(90)).toBe("90m");
    expect(spanLabel(720)).toBe("12h");
  });
});

describe("GitHub, for the human", () => {
  it("issues assigned to the human show with who gave them, go aside, and come back", async () => {
    backend.issueAside = vi.fn(async () => {});
    mount(
      snapshot({
        issues: [
          issue({ number: 21, title: "Wreck interior", lastOther: { by: "kim", at: ago(60) }, project: "scuba" }),
          issue({ number: 22, title: "Fan worm" }),
          issue({ number: 18, title: "Rusty modules", aside: true }),
        ],
      }),
    );
    expect(count("todo")).toBe("2");
    open("todo");
    // the newer word from someone else shows over who assigned it
    expect(texts(".pw-list .pw-item-sub")).toEqual(["kim wrote", "from kim"]);
    pick("issue:github.com/kim/game#22");
    button("Open on GitHub")!.click();
    expect(backend.open).toHaveBeenCalledWith("https://github.com/kim/game/issues/22");
    button("Set aside", detail())!.click();
    expect(backend.issueAside).toHaveBeenCalledWith("github.com/kim/game#22", true);
    $<HTMLButtonElement>('[data-sec="Set aside"] > .pw-group-head')!.click();
    pick("issue:github.com/kim/game#18");
    button("Bring back", detail())!.click();
    expect(backend.issueAside).toHaveBeenCalledWith("github.com/kim/game#18", false);
  });

  it("a host that cannot set issues aside shows them without the button", () => {
    mount(snapshot({ issues: [issue({ number: 5, title: "Fix it" })] }));
    open("todo");
    pick("issue:github.com/kim/game#5");
    expect(button("Set aside", detail())).toBeUndefined();
  });

  const deploy = (over: Partial<DeployView> = {}): DeployView => ({ key: "github.com/kim/game/actions/runs/7", url: "https://github.com/kim/game/actions/runs/7", repo: "kim/game", run: 7, workflow: "Deploy", title: "Release 0.3.29", environments: ["production"], startedBy: "me", since: ago(90), ...over });
  const foot = () => [...$(".pw-foot")!.querySelectorAll<HTMLButtonElement>("button")];

  it("a deployment waiting for the human is approved with a second press that names where it goes", async () => {
    let done!: () => void;
    backend.deployDecide = vi.fn(() => new Promise<void>((r) => (done = r)));
    const p = mount(snapshot({ deploys: [deploy()] }));
    expect(count("you")).toBe("1");
    expect($(".pw-head2")!.textContent).toContain("started by me");
    expect($(".pw-facts")!.textContent).toContain("production");
    expect(foot().map((b) => b.textContent)).toEqual(["Approve", "Reject"]);
    foot()[0]!.click();
    expect(backend.deployDecide).not.toHaveBeenCalled();
    expect(foot().map((b) => b.textContent)).toEqual(["Deploy to production", "Cancel"]);
    foot()[1]!.click();
    expect(foot().map((b) => b.textContent)).toEqual(["Approve", "Reject"]);
    foot()[0]!.click();
    foot()[0]!.click();
    expect(backend.deployDecide).toHaveBeenCalledWith(deploy().key, "approved");
    expect($(".pw-foot")!.textContent).toContain("Approving…");
    done();
    await tick();
    p.update(snapshot({ deploys: [] }));
    expect(count("you")).toBe("0");
  });

  it("a deployment the phone asked about says which machine carries it out, and why it could not", () => {
    backend.deployDecide = vi.fn(async () => {});
    const p = mount(snapshot({ deploys: [deploy({ asking: { decision: "approved", to: "mac", at: ago(1) } })] }));
    expect($(".pw-foot")!.textContent).toContain("Approving on mac…");
    expect(foot()).toHaveLength(0);
    p.update(snapshot({ deploys: [deploy({ error: "HTTP 422" })] }));
    expect(detail().textContent).toContain("Not done: HTTP 422");
  });

  it("notifications from people show why they came, open the page, and mark read", async () => {
    backend.inboxDone = vi.fn(async () => {});
    const thread = (id: string, over: Partial<InboxThread> = {}): InboxThread => ({ key: `github.com:${id}`, host: "github.com", id, repo: "kim/game", kind: "issue", number: Number(id), title: `Thread ${id}`, reason: "mention", by: "kim", url: `https://github.com/kim/game/issues/${id}`, at: ago(30), ...over });
    mount(snapshot({ inbox: [thread("21", { at: ago(40) }), thread("22", { reason: "author", by: "lee", kind: "pr", url: "https://github.com/kim/game/pull/22" })] }));
    expect(count("you")).toBe("2");
    pick("inbox:github.com:22");
    expect($(".pw-facts")!.textContent).toContain("Lee wrote");
    button("Open on GitHub", detail())!.click();
    expect(backend.open).toHaveBeenCalledWith("https://github.com/kim/game/pull/22");
    expect(backend.inboxDone).toHaveBeenCalledWith("github.com:22");
    await tick();
    pick("inbox:github.com:21");
    expect($(".pw-facts")!.textContent).toContain("Kim mentioned you");
    button("Mark read", detail())!.click();
    expect(backend.inboxDone).toHaveBeenCalledWith("github.com:21");
  });

  it("a notification click opens what it was about: an open pull request, or one that landed", () => {
    const at = (min: number, change: NewsItem["change"], n = 88): NewsItem => ({ at: ago(min), kind: "pr", key: `github.com/acme/app#${n}`, url: `https://github.com/acme/app/pull/${n}`, repo: "acme/app", number: n, title: "Fix login", change, session: "s-1", sessionTitle: "Login fix" });
    const p = mount(snapshot({ prs: [pr({ number: 90, title: "Open one" })], news: [at(5, "merged"), at(20, "ci_failed"), at(30, "ci_failed", 91)] }));
    expect(p.focusTarget("pr:github.com/acme/app#90")).toBe(true);
    expect($("h1")!.textContent).toBe("Open one");
    expect(p.focusTarget("pr:github.com/acme/app#88")).toBe(true);
    expect($(".pw-stamp")!.textContent).toBe("Merged");
    expect(texts(".pw-news-what")).toEqual(["merged", "CI failed"]);
    $("a.pw-owner")!.click();
    expect(backend.goto).toHaveBeenCalledWith("s-1");
    expect(p.focusTarget("news")).toBe(true);
    // nothing to show: the caller opens the page instead
    expect(p.focusTarget("issue:github.com/kim/game#99")).toBe(false);
  });
});

describe("redraws keep what the human is doing", () => {
  const note = (id: string) => $<HTMLTextAreaElement>(`textarea[data-card="${id}"]`)!;

  it("a card that changes keeps the field, the caret and what is written in it", () => {
    const b = card({ id: "c2", title: "Merge #88?", openedAt: ago(5) });
    const p = mount(snapshot({ cards: [b] }));
    const field = note("c2");
    field.focus();
    field.value = "after the CI run";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.setSelectionRange(5, 5);
    p.update(snapshot({ cards: [card({ id: "c1", title: "Older question", openedAt: ago(50) }), { ...b, title: "Merge #88 now?" }] }));
    expect(note("c2")).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("after the CI run");
    expect(field.selectionStart).toBe(5);
    expect($("h1")!.textContent).toBe("Merge #88 now?");
    // the older question took its place above; the one being answered stays open
    expect(texts(".pw-list .pw-item-title")).toEqual(["Older question", "Merge #88 now?"]);
  });

  it("a syllable being composed is left alone", () => {
    const b = card({ id: "c2", title: "Merge #88?" });
    const p = mount(snapshot({ cards: [b] }));
    const field = note("c2");
    field.focus();
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    field.value = "ㅎ";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    p.update(snapshot({ cards: [b, card({ id: "c3", title: "New one" })] }));
    expect(note("c2")).toBe(field);
    expect(field.value).toBe("ㅎ");
    // Enter ends the syllable, it does not send
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, isComposing: true, bubbles: true }));
    expect(backend.answer).not.toHaveBeenCalled();
  });

  it("what is written on a card is there again after looking at another", () => {
    mount(snapshot({ cards: [card({ id: "c1", title: "One?", openedAt: ago(9) }), card({ id: "c2", title: "Two?" })] }));
    note("c1").value = "half a thought";
    note("c1").dispatchEvent(new Event("input", { bubbles: true }));
    pick("card:c2");
    pick("card:c1");
    expect(note("c1").value).toBe("half a thought");
  });

  it("holds a redraw while a button is held down, so the press lands on what was under it", async () => {
    const p = mount(snapshot({ cards: [card({ id: "c1", title: "A?" })] }));
    root.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    p.update(snapshot({ cards: [card({ id: "c0", title: "Before", openedAt: ago(90) }), card({ id: "c1", title: "A?" })] }));
    expect(texts(".pw-list .pw-item-title")).toEqual(["A?"]);
    window.dispatchEvent(new Event("pointerup"));
    await tick(5);
    expect(texts(".pw-list .pw-item-title")).toEqual(["Before", "A?"]);
  });

  it("a video keeps its element when the card changes around it", async () => {
    backend.mediaUrl.mockImplementation(async (f: string) => `blob:${f}`);
    const c = card({ id: "c1", title: "Watch", kind: "try", attach: ["/c/a.mp4"] });
    const p = mount(snapshot({ cards: [c] }));
    await vi.waitFor(() => expect($("video")).not.toBeNull());
    const v = $("video");
    p.update(snapshot({ cards: [{ ...c, comments: [{ seq: 5, at: ago(0), by: "agent", text: "Shorter now" }] }] }));
    expect($(".pw-talk")!.textContent).toBe("Shorter now");
    expect($("video")).toBe(v);
  });
});

describe("sounds on a card", () => {
  const two = card({ id: "c1", title: "Which voice?", options: ["Boxes", "Glass"], attach: ["/c/boxes.mp3", "/c/glass.mp3", "/c/notes.txt"], media: { captions: ["Boxes", null, null], options: [1, 2, null] } });
  /** a sound's own state, which this environment does not keep: play and pause change it and tell */
  const live = (a: HTMLAudioElement, length: number) => {
    let paused = true;
    Object.defineProperties(a, { paused: { get: () => paused }, duration: { value: length }, currentTime: { value: 0, writable: true } });
    a.play = async () => {
      paused = false;
      a.dispatchEvent(new Event("play"));
    };
    a.pause = () => {
      paused = true;
      a.dispatchEvent(new Event("pause"));
    };
    a.dispatchEvent(new Event("loadedmetadata"));
    return a;
  };
  const shown = async () => {
    backend.mediaUrl.mockImplementation(async (f: string) => `blob:${f}`);
    const p = mount(snapshot({ cards: [two] }));
    await vi.waitFor(() => expect($$("audio[src]")).toHaveLength(2));
    const [a, b] = $$<HTMLAudioElement>("audio").map((x, i) => live(x, i ? 75 : 4.4)) as [HTMLAudioElement, HTMLAudioElement];
    await tick(5);
    return { p, a, b };
  };

  it("play where they are, under their captions and choices, and other files stay buttons", async () => {
    const { a } = await shown();
    expect(texts(".pw-sound-name")).toEqual(["Boxes", "glass.mp3"]);
    expect(texts(".pw-sound .pw-media-opt")).toEqual(["1", "2"]);
    expect(texts(".pw-sound-time")).toEqual(["0:00 / 0:04", "0:00 / 1:15"]);
    expect(texts(".pw-refs .pw-ref")).toEqual(["notes.txt"]);
    button("Play Boxes")!.click();
    await tick(5);
    expect(a.paused).toBe(false);
    expect(backend.open).not.toHaveBeenCalled();
    button("Pause Boxes")!.click();
    await tick(5);
    expect(a.paused).toBe(true);
    expect(button("Play Boxes")).toBeDefined();
  });

  it("are heard one at a time, and the one that gave way starts over", async () => {
    const { a, b } = await shown();
    button("Play Boxes")!.click();
    a.currentTime = 2;
    button("Play glass.mp3")!.click();
    await tick(5);
    expect([a.paused, b.paused, a.currentTime]).toEqual([true, false, 0]);
    // one the human paused keeps its place
    b.currentTime = 40;
    button("Pause glass.mp3")!.click();
    button("Play Boxes")!.click();
    expect([a.paused, b.paused, b.currentTime]).toEqual([false, true, 40]);
  });

  it("go to the moment picked on the bar", async () => {
    const { b } = await shown();
    const bar = $$<HTMLInputElement>(".pw-sound-bar")[1]!;
    bar.value = "30";
    bar.dispatchEvent(new Event("input", { bubbles: true }));
    await tick(5);
    expect(b.currentTime).toBe(30);
    expect(texts(".pw-sound-time")[1]).toBe("0:30 / 1:15");
  });

  it("keep playing when the card changes around them", async () => {
    const { p, a } = await shown();
    button("Play Boxes")!.click();
    p.update(snapshot({ cards: [{ ...two, comments: [{ seq: 5, at: ago(0), by: "agent", text: "Louder now" }] }] }));
    await tick(5);
    expect($("audio")).toBe(a);
    expect(a.paused).toBe(false);
  });

  it("that cannot be played are the button that opens the file", async () => {
    const { a } = await shown();
    a.dispatchEvent(new Event("error"));
    await tick(5);
    expect(texts(".pw-sound-name")).toEqual(["glass.mp3"]);
    button("boxes.mp3")!.click();
    expect(backend.open).toHaveBeenCalledWith("/c/boxes.mp3");
  });
});

describe("laying out a row of pictures and videos", () => {
  function row(n: number): HTMLElement {
    const r = document.createElement("div");
    r.className = "pw-media";
    for (let i = 0; i < n; i++) {
      const item = document.createElement("div");
      item.className = "pw-media-item";
      item.dataset.ar = String(1 + i * 0.3);
      item.appendChild(document.createElement(i === 0 ? "video" : "img"));
      r.appendChild(item);
    }
    document.body.appendChild(r);
    Object.defineProperty(r, "clientWidth", { configurable: true, value: 400 });
    return r;
  }

  it("does not take cells out of the page when their order stays", async () => {
    const r = row(3);
    layoutMedia(r);
    const moved: Node[] = [];
    const mo = new MutationObserver((ms) => ms.forEach((m) => moved.push(...Array.from(m.removedNodes))));
    mo.observe(r, { childList: true });
    Object.defineProperty(r, "clientWidth", { configurable: true, value: 380 });
    layoutMedia(r);
    await new Promise((done) => setTimeout(done, 0));
    mo.disconnect();
    // moving a cell stops its video and ends its full screen
    expect(moved).toEqual([]);
  });

  it("leaves a row alone while one of its videos is full screen", () => {
    const r = row(2);
    const video = r.querySelector("video")!;
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => video });
    try {
      layoutMedia(r);
      expect((r.firstElementChild as HTMLElement).style.width).toBe("");
    } finally {
      Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => null });
    }
    layoutMedia(r);
    expect((r.firstElementChild as HTMLElement).style.width).not.toBe("");
  });
});

describe("issue and pull request numbers on a card", () => {
  it("link in the title, the body and comments, and open in the browser", () => {
    mount(
      snapshot({
        cards: [card({ id: "c1", title: "Ship the ending (#829)?", body: "Built in #12", repo: "github.com/acme/app", comments: [{ seq: 2, at: ago(1), by: "agent", text: "Moved to ways#28" }] })],
        prs: [pr({ number: 12, title: "Ending" })],
        repos: ["github.com/acme/app", "github.com/kim/ways"],
      }),
    );
    expect($("h1")!.textContent).toBe("Ship the ending (#829)?");
    const a = $<HTMLAnchorElement>("h1 a")!;
    expect(a.href).toBe("https://github.com/acme/app/issues/829");
    a.click();
    expect(backend.open).toHaveBeenCalledWith("https://github.com/acme/app/issues/829");
    // the body goes to the host's Markdown with the link written in; a known pull request keeps its own URL
    expect($(".pw-body .pw-md")?.textContent).toBe('Built in [#12](https://github.com/acme/app/pull/12 "Ending")');
    expect($(".pw-talk a")?.getAttribute("href")).toBe("https://github.com/kim/ways/issues/28");
  });

  it("a card with no repository shows text", () => {
    mount(snapshot({ cards: [card({ id: "c2", title: "Also #6" })] }));
    expect($("h1 a")).toBeNull();
  });
});

describe("sessions that belong to no project", () => {
  const lost = snapshot({
    runs: [
      run({ id: "n1", title: "Try the mouthpiece", project: undefined, state: "idle", asks: { text: "Does it sound right?", via: "text", at: ago(9) } }),
      run({ id: "n2", title: "Planets", project: undefined }),
      run({ id: "g1", title: "Marbles", project: "game" }),
    ],
  });
  const none = () => button("No project", $(".pw-projects")!)!;

  it("are listed when No project is picked, as many as its count says", () => {
    mount(lost);
    expect(none().querySelector(".pw-count")!.textContent).toBe("1");
    none().click();
    expect(texts(".pw-list .pw-item-title")).toEqual(["Does it sound right?"]);
    // the one that asks is told once, though it is a session too
    expect(texts(".pw-list .pw-run-name")).toEqual(["Planets"]);
    expect($(".pw-list")!.textContent).not.toContain("Marbles");
  });

  it("stay picked when one of them is opened from elsewhere", () => {
    const p = mount(lost);
    none().click();
    p.focusTarget("run:n2");
    expect(none().getAttribute("aria-current")).toBe("page");
    p.focusTarget("run:g1");
    expect(none().getAttribute("aria-current")).toBeNull();
    expect($('[data-view="running"]')!.getAttribute("aria-current")).toBe("page");
  });
});

describe("an agent's pull request waiting on the human", () => {
  const one = pr({ number: 7, title: "Ready to merge", waitingOn: "merge", yourTurn: "merge", session: "s1" });

  it("needs the human, and leaves the ones waiting on others", () => {
    mount(snapshot({ prs: [one, pr({ number: 8, title: "In CI", waitingOn: "CI" })] }));
    expect(texts(".pw-list .pw-item-title")).toEqual(["Ready to merge"]);
    expect($(".pw-facts")!.textContent).toContain("Your merge");
    // the button only opens the page: the mark alone, with no word that sounds like it merges
    const mark = button("Open on GitHub", detail())!;
    expect(mark.textContent).toBe("");
    expect(mark.querySelector('[data-icon="github"]')).not.toBeNull();
    mark.click();
    expect(backend.open).toHaveBeenCalledWith(one.url);
    open("waiting");
    expect(texts(".pw-list .pw-item-title")).toEqual(["In CI"]);
  });

  it("is marked new until it has been on screen in the window in front, then stays as it is", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    try {
      backend.prsSeen = vi.fn(async () => {});
      const p = mount(snapshot({ prs: [one] }));
      const it = () => row("pr:github.com/acme/app#7")!;
      expect(it().classList.contains("is-unseen")).toBe(true);
      expect($('[data-view="you"] .pw-count')!.classList.contains("is-you")).toBe(true);
      // happy-dom lays nothing out: give the rows a place on screen
      for (const e of $$("[data-unseen]")) {
        e.getClientRects = () => [{}] as unknown as DOMRectList;
        e.getBoundingClientRect = () => ({ top: 100, bottom: 160, left: 0, right: 300 }) as DOMRect;
      }
      // the window is not in front: not seen
      focus.mockReturnValue(false);
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(5000);
      expect(backend.prsSeen).not.toHaveBeenCalled();
      // in front, on screen for a moment: seen
      focus.mockReturnValue(true);
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(1000);
      expect(backend.prsSeen).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1500);
      expect(backend.prsSeen).toHaveBeenCalledWith(["github.com/acme/app#7"]);
      // seen: still in the list, without the mark or the amber count
      p.update(snapshot({ prs: [{ ...one, seen: true }] }));
      expect(it().classList.contains("is-unseen")).toBe(false);
      expect($('[data-view="you"] .pw-count')!.classList.contains("is-you")).toBe(false);
      expect(count("you")).toBe("1");
    } finally {
      focus.mockRestore();
      vi.useRealTimers();
    }
  });

  it("lights only the dot of the project that has something new", () => {
    const seen = pr({ number: 7, title: "Ready to merge", waitingOn: "merge", yourTurn: "merge", project: "app", seen: true });
    mount(snapshot({ prs: [seen], cards: [card({ id: "c1", project: "game", title: "Ship it?" })] }));
    const amber = () => $('[data-view="you"] .pw-count')!.classList.contains("is-you");
    const side = (name: string) => $$<HTMLButtonElement>(".pw-projects button").find((b) => b.textContent!.startsWith(name))!;
    const dot = (name: string) => side(name).querySelector(".pw-dot")!.classList.contains("is-you");
    expect(amber()).toBe(true);
    expect([dot("app"), dot("game")]).toEqual([false, true]);
    // For you goes on counting every project, whichever is picked
    side("app").click();
    expect([count("you"), amber()]).toEqual(["2", true]);
  });

  it("can be put off as not the human's, and brought back", async () => {
    backend.ignorePr = vi.fn(async () => {});
    mount(snapshot({ prs: [one, pr({ number: 9, title: "Theirs to merge", waitingOn: "merge", ignored: true, session: "s1" })] }));
    button("Not mine")!.click();
    expect(backend.ignorePr).toHaveBeenCalledWith("github.com/acme/app#7", true);
    await vi.waitFor(() => expect(count("you")).toBe("0"));
    // one that is not theirs waits on others, tucked away, with a way back
    open("waiting");
    $<HTMLButtonElement>('[data-sec="Not yours"] > .pw-group-head')!.click();
    pick("pr:github.com/acme/app#9");
    button("Bring back")!.click();
    expect(backend.ignorePr).toHaveBeenCalledWith("github.com/acme/app#9", false);
  });
});

describe("the Refresh button", () => {
  const refreshButton = () => $<HTMLButtonElement>('button[aria-label="Refresh"]')!;

  it("reads the sources again where the host can, spinning until done, and only once at a time", async () => {
    let done!: () => void;
    const reload = vi.fn(() => new Promise<void>((r) => (done = r)));
    const refresh = vi.fn();
    mount(snapshot(), { reload, refresh });
    refreshButton().click();
    refreshButton().click();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(refreshButton().classList.contains("is-busy")).toBe(true);
    done();
    await new Promise((r) => setTimeout(r, 0));
    expect(refreshButton().classList.contains("is-busy")).toBe(false);
  });

  it("says when reading failed, and only redraws on a host that cannot read", async () => {
    mount(snapshot(), { reload: () => Promise.reject(new Error("gh is not signed in")) });
    refreshButton().click();
    await new Promise((r) => setTimeout(r, 0));
    expect(notices).toContain("gh is not signed in");
    const refresh = vi.fn();
    mount(snapshot(), { refresh });
    refreshButton().click();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("replies", () => {
  const said = (session: string, min: number, over: Partial<Exchange> = {}): Exchange => ({ id: `${session}@${ago(min)}`, session, runtime: "claude-code", at: ago(min), said: `words ${min}`, project: "app", from: `Session ${session}`, ...over });
  const answered = (session: string, min: number, over: Partial<Exchange> = {}) => said(session, min, { answer: `**answer** ${min}`, answeredAt: ago(min - 1), ...over });
  const focused = () => vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const list = () => $$(".pw-list .pw-group").map((g) => [g.querySelector(".pw-group-head")?.textContent, ...[...g.querySelectorAll(".pw-item-title")].map((t) => t.textContent)]);

  it("lists answers not read first, then what is being answered, then the days", () => {
    mount(
      snapshot({
        runs: [run({ id: "s1", title: "One" })],
        exchanges: [said("s1", 2), answered("s2", 10), answered("s3", 20, { read: true }), said("s4", 30, { stopped: true }), answered("s5", 60 * 30)],
      }),
    );
    expect(count("replies")).toBe("2");
    open("replies");
    expect(list()).toEqual([
      ["Not read yet", "words 10", "words 1800"],
      ["Being answered", "words 2"],
      ["Today", "words 20", "words 30"],
    ]);
    expect(row(`said:s2@${ago(10)}`)!.textContent).toContain("app · Session s2");
    expect(row(`said:s2@${ago(10)}`)!.textContent).toContain("answer 10");
    expect(row(`said:s4@${ago(30)}`)!.textContent).toContain("Stopped before an answer");
  });

  it("never counts as something that needs the human", () => {
    mount(snapshot({ exchanges: [answered("s2", 10)] }));
    expect(count("you")).toBe("0");
  });

  it("marks an answer read once it was open for a moment, and keeps it in its place meanwhile", () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    const focus = focused();
    backend.exchangesRead = vi.fn(async () => {});
    const x = answered("s2", 10);
    mount(snapshot({ exchanges: [x, answered("s3", 20)] }));
    open("replies");
    pick(`said:${x.id}`);
    expect(detail().textContent).toContain("**answer** 10");
    expect(backend.exchangesRead).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2500);
    expect(backend.exchangesRead).toHaveBeenCalledWith([x.id]);
    expect(count("replies")).toBe("1");
    expect(list()[0]).toEqual(["Not read yet", "words 10", "words 20"]);
    pick(`said:s3@${ago(20)}`);
    expect(list()).toEqual([["Not read yet", "words 20"], ["Today", "words 10"]]);
    focus.mockRestore();
    vi.useRealTimers();
  });

  it("marks all of them read at once", () => {
    backend.exchangesRead = vi.fn(async () => {});
    mount(snapshot({ exchanges: [answered("s2", 10), answered("s3", 20), answered("s4", 30, { read: true })] }));
    open("replies");
    button("Mark all read")!.click();
    expect(backend.exchangesRead).toHaveBeenCalledWith([`s2@${ago(10)}`, `s3@${ago(20)}`]);
    expect(count("replies")).toBe("0");
    expect(button("Mark all read")).toBeUndefined();
  });

  it("shows the last report when more came after the answer, and opens the session", () => {
    const x = answered("s2", 10, { later: { n: 3, at: ago(2), text: "All of it landed" } });
    mount(snapshot({ exchanges: [x] }));
    open("replies");
    pick(`said:${x.id}`);
    expect(detail().textContent).toContain("The last of 3 reports since");
    expect(detail().textContent).toContain("All of it landed");
    button("Open session")!.click();
    expect(backend.goto).toHaveBeenCalledWith("s2");
  });

  it("folds long words under the first of them", () => {
    const x = answered("s2", 10, { said: "please ".repeat(60) + "\nand the end" });
    mount(snapshot({ exchanges: [x] }));
    open("replies");
    pick(`said:${x.id}`);
    expect(detail().textContent).not.toContain("and the end");
    button("All you said")!.click();
    expect(detail().textContent).toContain("and the end");
  });

  it("offers no session that cannot be opened from here", () => {
    const x = answered("s2", 10, { device: "pc" });
    mount(snapshot({ exchanges: [x] }));
    open("replies");
    pick(`said:${x.id}`);
    expect(button("Open session")).toBeUndefined();
    expect(detail().textContent).toContain("Runs on pc");
  });

  it("shows in a project what is going on, not the days before", () => {
    mount(snapshot({ runs: [run({ id: "s1", title: "One" })], exchanges: [said("s1", 2), answered("s2", 10), answered("s3", 20, { read: true }), answered("s4", 25, { project: "game" })] }));
    $(`[data-project="app"]`)!.click();
    expect(list().find((g) => g[0] === "Replies")).toEqual(["Replies", "words 10", "words 2"]);
  });

  it("opens by its key", () => {
    mount(snapshot({ exchanges: [answered("s2", 10)] }));
    key("^", { code: "Digit6", altKey: true });
    expect($(".pw-listhead h2")!.textContent).toBe("Replies");
  });

  const write = (text: string) => {
    const box = $<HTMLTextAreaElement>(".pw-detail .pw-note")!;
    box.value = text;
    box.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("goes on from an answer: the words go to its session, and are shown on their way", async () => {
    const x = answered("s2", 10);
    const id = `s2@${ago(0)}`;
    backend.exchangeReply = vi.fn(async () => id);
    mount(snapshot({ exchanges: [x], listeners: [{ consumer: "c", scope: "session", session: "s2", pid: 1, since: ago(5) }] as Snapshot["listeners"] }));
    open("replies");
    pick(`said:${x.id}`);
    expect(detail().textContent).not.toContain("not listening");
    expect(button("Send")!.disabled).toBe(true);
    write("and for the phone?");
    await tick();
    button("Send")!.click();
    await tick(20);
    expect(backend.exchangeReply).toHaveBeenCalledWith(x.id, { text: "and for the phone?", attach: undefined });
    expect(detail().querySelector("h1")!.textContent).toBe("and for the phone?");
    expect(detail().textContent).toContain("On its way to the session");
    expect(count("replies")).toBe("0");
    // back to what it is about
    button("About")!.click();
    expect(detail().querySelector("h1")!.textContent).toBe("words 10");
  });

  it("keeps what was written when it could not be sent", async () => {
    const x = answered("s2", 10);
    backend.exchangeReply = vi.fn(async () => Promise.reject(new Error("no room")));
    mount(snapshot({ exchanges: [x] }));
    open("replies");
    pick(`said:${x.id}`);
    write("again");
    await tick();
    button("Send")!.click();
    await tick(20);
    expect(notices).toEqual(["Could not send it: no room"]);
    expect($<HTMLTextAreaElement>(".pw-detail .pw-note")!.value).toBe("again");
  });

  it("says before sending when the session is closed, and takes nothing for an archived one", () => {
    backend.exchangeReply = vi.fn(async () => "");
    const a = answered("s2", 10);
    const b = answered("s3", 20, { archived: true });
    mount(snapshot({ exchanges: [a, b] }));
    open("replies");
    pick(`said:${a.id}`);
    expect(detail().textContent).toContain("This session is not listening now. It gets this when you next write to it there.");
    pick(`said:${b.id}`);
    expect(detail().textContent).toContain("This session is archived.");
    expect($(".pw-detail .pw-note")).toBeNull();
    expect(button("Open session")).toBeDefined();
  });
});

describe("machines", () => {
  const machines: Snapshot["machines"] = [
    { name: "mac", at: ago(0), os: "macos", cpu: { percent: 20 } },
    {
      name: "render-box",
      at: ago(0),
      by: "mac",
      cpu: { percent: 70 },
      actions: ["Pause"],
      reports: [
        {
          name: "Queue",
          at: ago(0),
          jobs: [
            { title: "Trailer", state: "working", who: "cut-session", progress: 0.5, startedAt: ago(10), eta: ago(-20) },
            { title: "Stills", state: "waiting", why: "The card is taken", who: "0b1f6e0e-1111-4222-8333-444455556666" },
            ...[1, 2, 3, 4].map((n) => ({ title: `Old ${n}`, state: "done" as const, endedAt: ago(60 * n) })),
          ],
        },
      ],
    },
    { name: "gone", at: ago(200), error: "timed out", cpu: { percent: 1 } },
  ];
  const s = () => snapshot({ machines, runs: [run({ id: "cut-session", title: "Trailer cut" })], devices: { me: "mac", others: [] } });
  const nav = (name: string) => $(`[data-machine="${name}"]`)!;
  const part = (name: string) => $(`[data-machine-row="${name}"]`)!;

  it("are in the menu with how each is, and open on one page", () => {
    mount(s());
    expect(nav("render-box").querySelector(".pw-dot")!.className).toContain("is-go");
    expect(nav("render-box").querySelector(".pw-count")!.textContent).toBe("2");
    expect(nav("gone").querySelector(".pw-dot")!.className).toContain("is-bad");
    nav("render-box").click();
    const t = part("render-box").textContent!;
    expect(t).toContain("10 min, about 20 min left");
    expect(t).toContain("Trailer cut"); // the session that asked, by its name
    expect(t).toContain("The card is taken");
    expect(t).not.toContain("0b1f6e0e");
    expect(t).not.toContain("Old 4");
    button("1 more", part("render-box"))!.click();
    expect(part("render-box").textContent).toContain("Old 4");
    expect(part("mac").textContent).toContain("Trailer cut");
    expect(part("gone").textContent).toContain("timed out");
  });

  it("name the session behind a job and go to it with a line about the job", async () => {
    const jobs = [
      { title: "Trailer", state: "working" as const, who: "cut-session", with: "Blender", progress: 0.5 },
      { title: "Tests", state: "failed" as const, session: { id: "ended-session", name: "Login fix" }, who: "0b1f6e0e-1111-4222-8333-444455556666", why: "3 failed", url: "https://ci.test/7" },
      { title: "Stills", state: "waiting" as const, who: "Ana" },
    ];
    backend.goto = vi.fn(async () => "Opened");
    mount(snapshot({ machines: [{ name: "pc", at: ago(0), reports: [{ name: "Queue", at: ago(0), jobs }] }], runs: [run({ id: "cut-session", title: "Trailer cut" })], devices: { me: "mac", others: [] } }));
    nav("pc").click();
    const names = [...part("pc").querySelectorAll<HTMLElement>(".pw-jobby")];
    expect(names.map((b) => b.textContent)).toEqual(["Trailer cut", "Login fix"]);
    expect(part("pc").textContent).toContain("Ana");
    names[1]!.click();
    await tick();
    expect(backend.goto).toHaveBeenCalledWith("ended-session", 'About the job "Tests" on pc (failed; 3 failed; https://ci.test/7): ');
    expect(notices[0]).toContain("Opened Login fix");
  });

  it("run a button on its second press only", async () => {
    backend.machineDo = vi.fn(async () => "queue stopped");
    mount(s());
    nav("render-box").click();
    button("Pause")!.click();
    expect(backend.machineDo).not.toHaveBeenCalled();
    button("Press again: Pause")!.click();
    await tick();
    expect(backend.machineDo).toHaveBeenCalledWith("render-box", "Pause");
    expect(notices).toEqual(["queue stopped"]);
  });

  it("show no buttons where the host runs none, and nothing at all where no machine is read", () => {
    const p = mount(s());
    nav("render-box").click();
    expect(button("Pause")).toBeUndefined();
    p.update(snapshot());
    expect($(".pw-machinenav")).toBeNull();
  });

  it("open from the board and the phone", () => {
    width(390);
    const p = mount(s());
    button("Machines")!.click();
    expect(p.view).toBe("machines");
    expect(part("mac")).not.toBeNull();
    button("Back")!.click();
    expect(p.view).toBe("you");
  });
});
