/** The two layouts, and the lists in them. */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { projectOf } from "../../../src/core/needs.js";
import { Age, Bars, Count, Icon, lateBy, SiteIcon } from "./bits";
import { Detail } from "./detail";
import { Machines, MachineNav } from "./machines";
import { type BoardLine, boardLines, doneItems, inProject, isLive, isStopped, type Item, type Listed, NONE, runningRoots, stretches, type View, VIEW_WORD, VIEWS } from "./model";
import { still } from "./motion";
import type { Layout, Panel } from "./panel";
import { type Lane, Scene } from "./scene";
import { Timeline } from "./timeline";

const VIEW_SHORT: Record<Listed, string> = { ...VIEW_WORD, waiting: "Waiting", done: "Done" };
const VIEW_ICON: Record<Listed, string> = { you: "user", todo: "square-check", running: "activity", waiting: "hourglass", done: "circle-check", replies: "message-square-reply", past: "history" };

export function App({ p }: { p: Panel }): JSX.Element {
  if (!p.snapshot)
    return (
      <div class="pw-frame is-empty">
        <div class="pw-top">
          <Switch p={p} />
        </div>
        <Trouble p={p} />
        {p.error ? null : <p class="pw-loading">Loading…</p>}
      </div>
    );
  if (p.layout === "board") return <Board p={p} />;
  if (p.size === "narrow") return <Narrow p={p} />;
  if (p.view === "machines")
    return (
      <div class="pw-frame is-inbox is-clear">
        <Side p={p} />
        <main class="pw-main">
          <Trouble p={p} />
          <Machines p={p} />
        </main>
      </div>
    );
  // nothing to list and nothing to read: the lanes take the whole window
  const clear = p.view === "you" && !p.sel && !p.items("you").length;
  if (clear)
    return (
      <div class="pw-frame is-inbox is-clear">
        <Side p={p} />
        <main class="pw-main">
          <Trouble p={p} />
          <Rest p={p} />
        </main>
      </div>
    );
  // the list itself has what is running when that, or one project, is what is looked at
  const rail = p.size === "wide" && p.view !== "running" && p.view !== "project";
  return (
    <div class={`pw-frame is-inbox${rail ? " has-rail" : ""}${rail && p.railFolded ? " is-rail-folded" : ""}`}>
      <Side p={p} />
      <div class="pw-listcol">
        {p.view === "past" ? <PastHead p={p} /> : <ListHead p={p} />}
        <Trouble p={p} />
        <List p={p} view={p.view} />
      </div>
      <main class="pw-main">{p.sel ? <Detail p={p} k={p.sel} /> : <Rest p={p} />}</main>
      {rail ? <Rail p={p} /> : null}
    </div>
  );
}

// ------------------------------------------------------------------ the frame

/** Inbox or board. The mark under the picked one slides across. */
export function Switch({ p }: { p: Panel }): JSX.Element {
  const one = (l: Layout, word: string, key: string) => (
    <button role="tab" aria-selected={p.layout === l} title={`${word} (⌘${key})`} onClick={() => p.setLayout(l)}>
      {word}
    </button>
  );
  return (
    <div class={`pw-switch is-${p.layout}`} role="tablist" aria-label="Layout" data-morph="switch">
      <i aria-hidden="true" />
      {one("inbox", "Inbox", "1")}
      {one("board", "Board", "2")}
    </div>
  );
}

/** Refresh, and the host's own controls. */
function Tools({ p }: { p: Panel }): JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    ref.current!.replaceChildren();
    p.host.decorateHead?.(ref.current!);
  }, [p.headVersion]);
  return (
    <div class="pw-tools" data-morph="tools">
      {p.snapshot?.machines && (p.size === "narrow" || p.layout === "board") ? (
        <button class="pw-icon-btn" aria-label="Machines" title="Machines" onClick={() => p.openMachines()}>
          <Icon p={p} name="server" />
        </button>
      ) : null}
      <button class={`pw-icon-btn${p.reloading ? " is-busy" : ""}`} aria-label="Refresh" title={p.reloading ? "Reading GitHub…" : "Refresh"} onClick={() => void p.reload()}>
        <Icon p={p} name="refresh-cw" />
      </button>
      <span ref={ref} class="pw-host-tools" />
    </div>
  );
}

function viewCount(p: Panel, v: Listed): number {
  if (v === "replies") return p.items(v).filter((i) => i.fresh).length;
  return p.items(v).filter((i) => !i.tucked).length;
}

const OPTION = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌥" : "Alt+";

/** A list's name with its key, by its place in the menu. */
function listTitle(p: Panel, v: Listed): string {
  return `${VIEW_WORD[v]} (${OPTION}${p.lists().indexOf(v) + 1})`;
}

function Nav({ p, short }: { p: Panel; short?: boolean }): JSX.Element {
  const urgent = p.items("you").some((i) => i.counts);
  return (
    <nav class={short ? "pw-tabs" : "pw-nav"} aria-label="Lists">
      {VIEWS.map((v) => {
        const n = viewCount(p, v);
        // past cards are reached through what is done where there is no room for their own entry
        const on = v === p.view || (!!short && v === "done" && p.view === "past");
        return (
          <button key={v} data-view={v} title={short ? undefined : listTitle(p, v)} class={on ? "is-on" : ""} aria-current={on ? "page" : undefined} onClick={() => p.setView(v)}>
            <Icon p={p} name={VIEW_ICON[v]} />
            <span>{(short ? VIEW_SHORT : VIEW_WORD)[v]}</span>
            <Count n={n} cls={`${v === "you" && n ? (urgent ? "is-you" : "is-seen") : ""}${n ? "" : " is-zero"}`} />
          </button>
        );
      })}
      {!short && p.backend.past ? (
        <button data-view="past" title={listTitle(p, "past")} class={p.view === "past" ? "is-on" : ""} aria-current={p.view === "past" ? "page" : undefined} onClick={() => p.setView("past")}>
          <Icon p={p} name={VIEW_ICON.past} />
          <span>{VIEW_WORD.past}</span>
        </button>
      ) : null}
    </nav>
  );
}

function Side({ p }: { p: Panel }): JSX.Element {
  const s = p.snapshot!;
  const { lines, quiet } = boardLines(p.items("you"), p.items("todo"), s, p.nameOf);
  const open = !!p.folds.get("projects:quiet");
  const row = (name: string, dot: string, n: number) => {
    const on = p.view === "project" && p.project === name;
    return (
      <button key={name} data-project={name} class={on ? "is-on" : ""} aria-current={on ? "page" : undefined} title={`Everything in ${name}`} onClick={() => p.openProject(name)}>
        <span class={`pw-dot ${dot}`} />
        <span class="pw-one">{name}</span>
        {n ? <Count n={n} /> : null}
      </button>
    );
  };
  return (
    <aside class="pw-side">
      <div class="pw-top">
        <Switch p={p} />
      </div>
      <Nav p={p} />
      <h2>Projects</h2>
      <div class="pw-nav pw-projects">
        {lines.map((l) => row(l.project, l.you.some((i) => i.counts) ? "is-you" : l.running.some((i) => i.tone === "bad") ? "is-bad" : l.running.length ? "is-go" : "", l.you.length))}
        {quiet.length ? (
          <button class="is-dim" aria-expanded={open} onClick={() => p.toggleFold("projects:quiet", !open)}>
            {open ? "Hide quiet ones" : `${quiet.length} quiet`}
          </button>
        ) : null}
        {open ? quiet.map((n) => row(n, "", 0)) : null}
      </div>
      <MachineNav p={p} />
      <Tools p={p} />
    </aside>
  );
}

function ListHead({ p }: { p: Panel }): JSX.Element {
  return (
    <div class="pw-top pw-listhead">
      <h2 class="pw-one">{p.view === "project" ? p.project : VIEW_WORD[p.view as Listed]}</h2>
      {p.view === "replies" && p.backend.exchangesRead && p.items().some((i) => i.fresh) ? (
        <button class="pw-readall" onClick={() => p.readAll()}>
          Mark all read
        </button>
      ) : null}
      {p.view === "project" && p.size === "narrow" ? (
        <button class="pw-icon-btn" title="Show every project" aria-label="Show every project" onClick={() => p.setView("you")}>
          <Icon p={p} name="x" />
        </button>
      ) : null}
    </div>
  );
}

/** Where past cards are looked up: by any word on them, and by project. */
function PastHead({ p }: { p: Panel }): JSX.Element {
  const { total, projects } = p.pastCount();
  return (
    <div class="pw-pasthead">
      <div class="pw-top pw-listhead">
        <h2>{VIEW_WORD.past}</h2>
        {p.past ? <span class="pw-mid">{total.toLocaleString("en-US")}</span> : null}
      </div>
      <div class="pw-find">
        <label>
          <Icon p={p} name="search" />
          <input type="search" placeholder="Search" aria-label="Search past cards" value={p.pastText} onInput={(e) => p.searchPast(e.currentTarget.value)} />
        </label>
        <select aria-label="Project" value={p.pastProject ?? ""} onChange={(e) => p.setPastProject(e.currentTarget.value || undefined)}>
          <option value="">Every project</option>
          {projects.map((x) => (
            <option key={x.name} value={x.name}>{`${x.name} (${x.n})`}</option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** The end of the past cards that are here: coming into view, it brings the next ones. */
function Older({ p }: { p: Panel }): JSX.Element | null {
  const ref = useRef<HTMLButtonElement>(null);
  const here = p.past?.cards.length ?? 0;
  const left = (p.past?.total ?? 0) - here;
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && p.olderPast(), { rootMargin: "400px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [here, left > 0]);
  return left > 0 ? (
    <button class="pw-older" ref={ref} onClick={() => p.olderPast()}>
      {`${left.toLocaleString("en-US")} older`}
    </button>
  ) : null;
}

/** What stops news from coming in: GitHub that is not read, or a command line that does not answer. */
function Trouble({ p }: { p: Panel }): JSX.Element | null {
  const g = p.snapshot?.github;
  const out: JSX.Element[] = [];
  if (g?.enabled && g.failing) {
    // pull request news stops for every agent until some reader gets through again
    const since = g.fetchedAt ? `since ${new Date(g.fetchedAt).toLocaleString()}` : "yet";
    out.push(
      g.unreachable ? (
        // offline or asleep: nothing to fix in parawatch, and it recovers on its own
        <div key="gh" class="pw-trouble is-offline">
          <b>GitHub could not be reached</b>
          <p>{`No pull request news ${since}. ${g.error ?? "The network did not answer"}.`}</p>
          <p>Check this machine's network. GitHub is read again on its own once it answers.</p>
        </div>
      ) : (
        <div key="gh" class="pw-trouble">
          <b>GitHub is not being read</b>
          <p>{`No pull request news ${since}. ${g.failedBy ? `${g.failedBy[0]!.toUpperCase()}${g.failedBy.slice(1)}` : "A reader"} failed: ${g.error ?? "unknown error"}.`}</p>
          <p>Run parawatch doctor in a terminal. If gh is installed somewhere unusual, set github.cli in config.json.</p>
        </div>
      ),
    );
  }
  if (p.error)
    out.push(
      <div key="cli" class="pw-trouble">
        <b>parawatch did not answer</b>
        <p>{p.error}</p>
        <p>Check that the parawatch command line is installed: run parawatch doctor in a terminal.</p>
      </div>,
    );
  return out.length ? <>{out}</> : null;
}

// ------------------------------------------------------------------ lists

/** The rows of a list. The mark behind the picked row slides from one to the next. */
function List({ p, view }: { p: Panel; view: View }): JSX.Element {
  const items = p.items(view);
  // which list this is: one project's is another than the next one's
  const id = view === "project" ? `project ${p.project}` : view;
  const box = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLElement>(null);
  const placed = useRef<string>();
  const plain = p.size === "narrow" || view === "running";
  const late = lateBy(p);
  useLayoutEffect(() => {
    const m = mark.current;
    if (!m) return;
    const on = box.current!.querySelector<HTMLElement>(".pw-item.is-on");
    m.style.opacity = on ? "1" : "0";
    if (on) {
      // the first time it only appears; from then on it travels
      m.style.transition = placed.current === id ? "" : "none";
      m.style.transform = `translateY(${on.offsetTop}px)`;
      m.style.height = `${on.offsetHeight}px`;
      if (placed.current !== id) void m.offsetHeight;
    }
    placed.current = on ? id : undefined;
  });
  // another search starts from its newest card, another project from its top
  useLayoutEffect(() => {
    if (view === "past" || view === "project") box.current!.scrollTop = 0;
  }, [id, p.pastText, p.pastProject]);
  const groups: { name?: string; items: Item[] }[] = [];
  for (const i of items) {
    const last = groups[groups.length - 1];
    if (last && last.name === i.group) last.items.push(i);
    else groups.push({ name: i.group, items: [i] });
  }
  return (
    <div class="pw-list" ref={box} data-list={view}>
      {plain ? null : <i class="pw-mark" ref={mark} aria-hidden="true" />}
      {items.length ? null : <Nothing p={p} view={view} />}
      {groups.map((g) => {
        const tucked = !!g.items[0]!.tucked;
        const name = `${view}:${g.name}`;
        const open = !tucked || !!p.folds.get(name);
        return (
          <div key={g.name ?? "all"} class="pw-group" data-sec={g.name}>
            {g.name ? (
              tucked ? (
                <button class="pw-group-head" aria-expanded={open} onClick={() => p.toggleFold(name, !open)}>
                  <Icon p={p} name="chevron-right" />
                  {g.name}
                  <Count n={g.items.length} />
                </button>
              ) : (
                <h3 class="pw-group-head">{g.name}</h3>
              )
            ) : null}
            {open ? g.items.map((i) => (i.run && (view === "running" || (view === "project" && !i.verb)) ? <RailRow key={i.key} p={p} i={i} late={late} list={id} /> : <Row key={i.key} p={p} i={i} view={view} />)) : null}
          </div>
        );
      })}
      {view === "past" ? <Older p={p} /> : null}
      {view === "done" && p.size === "narrow" && p.backend.past ? (
        <button class="pw-older" onClick={() => p.setView("past")}>
          {VIEW_WORD.past}
          <Icon p={p} name="chevron-right" />
        </button>
      ) : null}
    </div>
  );
}

function Row({ p, i, view }: { p: Panel; i: Item; view: View }): JSX.Element {
  const on = p.sel === i.key;
  // a long list that is only looked through: its rows do not glide, and the day is over them
  const past = view === "past";
  return (
    <button
      class={`pw-item is-${i.tone}${on ? " is-on" : ""}${i.unseen ? " is-unseen" : ""}${p.busy.has(i.key) ? " is-busy" : ""}`}
      data-key={i.key}
      data-flip={past ? undefined : `${view}${view === "project" ? p.project : ""}|${i.key}`}
      data-morph={past || (on && p.size === "narrow") ? undefined : i.key}
      data-unseen={i.unseen ? i.pr!.key : undefined}
      aria-current={on ? "true" : undefined}
      onClick={() => p.select(i.key)}
      onDblClick={() => i.run && p.canOpen(i.run) && p.goto(i.run.id)}
    >
      <span class="pw-item-top">
        {i.verb ? <b>{i.verb}</b> : <span class={`pw-dot is-${i.tone}`} />}
        <span class="pw-one">{view === "project" ? (i.num ?? i.who ?? (i.verb ? "" : i.was)) : i.who ? [i.project, i.who].filter(Boolean).join(" · ") : [i.project, i.num].filter(Boolean).join(" ")}</span>
        {i.dated && i.at ? <time class="pw-age">{new Date(i.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time> : <Age at={i.at} />}
      </span>
      <span class="pw-item-title">{i.title}</span>
      {i.sub ? <span class="pw-item-sub pw-one">{i.sub}</span> : null}
    </button>
  );
}

const EMPTY: Record<Listed, string> = {
  you: "Nothing needs you",
  todo: "Nothing to do",
  running: "No session is running",
  waiting: "Nothing waits on others",
  done: "Nothing finished today",
  replies: "Nothing said in the last three days",
  past: "No closed cards",
};

function Nothing({ p, view }: { p: Panel; view: View }): JSX.Element {
  if (view === "past" && (p.pastError || !p.past || p.pastText.trim()))
    return (
      <div class="pw-nothing">
        <p>{p.pastError ? `Past cards could not be read: ${p.pastError}` : p.past ? `No card with “${p.pastText.trim()}”${p.pastProject ? ` in ${p.pastProject}` : ""}` : "Loading…"}</p>
      </div>
    );
  if (view === "replies" && !p.snapshot?.exchanges)
    return (
      <div class="pw-nothing">
        <p>Reading what was said…</p>
      </div>
    );
  return (
    <div class="pw-nothing">
      <p>{view === "project" ? `Nothing goes on in ${p.project}` : view === "past" && p.pastProject ? `${EMPTY.past} in ${p.pastProject}` : EMPTY[view as Listed]}</p>
      {view === "you" && p.size === "narrow" ? <Lanes p={p} /> : null}
    </div>
  );
}

// ------------------------------------------------------------------ with nothing picked

/** The reading side at rest: the lanes, or the timeline when looking at what runs. */
function Rest({ p }: { p: Panel }): JSX.Element {
  const s = p.snapshot!;
  if (p.view === "project") {
    const runs = s.runs.filter((r) => inProject(projectOf(r, s), p.project!));
    return (
      <div class="pw-rest is-timeline">
        <div class="pw-head2">
          <h1>{p.project}</h1>
          <p class="pw-mid">{running(p, p.project)}</p>
        </div>
        {runs.length ? (
          <div class="pw-body">
            <Timeline p={p} runs={runs} />
          </div>
        ) : null}
      </div>
    );
  }
  if (p.view === "running")
    return (
      <div class="pw-rest is-timeline">
        <div class="pw-head2">
          <h1>{running(p)}</h1>
        </div>
        <div class="pw-body">
          <Timeline p={p} runs={s.runs} grouped />
        </div>
      </div>
    );
  const landed = doneItems(s).filter((i) => i.verb === "Merged").length;
  return (
    <div class="pw-rest">
      <div class="pw-head2">
        <h1>{p.view === "you" ? "Nothing needs you" : VIEW_WORD[p.view as Listed]}</h1>
        <p class="pw-mid">{[running(p), landed ? `${landed} pull request${landed === 1 ? "" : "s"} merged today` : ""].filter(Boolean).join(", ")}</p>
      </div>
      <Lanes p={p} />
    </div>
  );
}

/** How many sessions run, in one project or in all. */
function running(p: Panel, project?: string): string {
  const s = p.snapshot!;
  const live = runningRoots(s).live.filter((r) => !project || inProject(projectOf(r, s), project));
  const bad = live.filter(isStopped).length;
  const n = live.length - bad;
  return `${n ? `${n} session${n === 1 ? "" : "s"} running` : "No session running"}${bad ? `, ${bad} stopped` : ""}`;
}

/** The running sessions as lanes joining the day's trunk (scene.ts), with their names laid over it. */
export function Lanes({ p, slim }: { p: Panel; slim?: boolean }): JSX.Element {
  const s = p.snapshot!;
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene>();
  const late = lateBy(p);
  const tone = (r: (typeof s.runs)[number]): Lane["tone"] => {
    const held = p.items("you").some((i) => i.run?.id === r.id || i.pr?.session === r.id || s.cards.some((c) => `card:${c.id}` === i.key && c.session === r.id));
    return isStopped(r) ? "bad" : held && !isLive(r) ? "you" : r.asks ? "you" : isLive(r) ? "go" : "rest";
  };
  const runs = runningRoots(s).live.slice(0, 14);
  const row = slim ? 10 : 40;
  const drop = slim ? 20 : 38;
  const left = slim ? 14 : p.size === "narrow" ? 14 : 320;
  const top = slim ? 4 : 8;
  useLayoutEffect(() => {
    const it = new Scene(canvas.current!);
    scene.current = it;
    return () => it.stop();
  }, []);
  useLayoutEffect(() => {
    const now = Date.now();
    scene.current?.set(
      {
        lanes: runs.map((r) => ({ key: r.id, busy: stretches(r.activity, late, 60), tone: tone(r), pace: Math.min(1, (r.activity ?? []).filter((m) => m + late < 15).length / 15) })),
        landed: (s.news ?? []).filter((n) => n.change === "merged").map((n) => (now - Date.parse(n.at)) / 3_600_000).filter((h) => h <= 24),
      },
      { left, top, row, drop },
    );
  });
  return (
    <div class={`pw-lanes${slim ? " is-slim" : ""}`} style={{ height: `${top + runs.length * row + drop + (slim ? 12 : 26)}px` }}>
      <canvas ref={canvas} aria-hidden="true" />
      {slim
        ? null
        : runs.map((r, i) => (
            <button
              key={r.id}
              class="pw-lane-name"
              style={{ top: `${top + i * row}px`, height: `${row}px`, width: p.size === "narrow" ? "100%" : `${left - 16}px` }}
              onClick={() => p.focusTarget(`run:${r.id}`)}
              onPointerEnter={() => scene.current && (scene.current.hot = r.id)}
              onPointerLeave={() => scene.current && (scene.current.hot = undefined)}
            >
              <span class="pw-one">{p.nameOf(r)}</span>
              <small class="pw-one">{projectOf(r, s) ?? NONE}</small>
            </button>
          ))}
      {slim ? null : <span class="pw-trunk-word">{still() ? "" : "Last 24 hours"}</span>}
    </div>
  );
}

// ------------------------------------------------------------------ the running column

function Rail({ p }: { p: Panel }): JSX.Element {
  const items = p.items("running");
  const late = lateBy(p);
  const live = items.filter((i) => !i.tucked);
  const quiet = items.filter((i) => i.tucked);
  const open = !!p.folds.get("rail:quiet");
  const groups = [...new Set(live.map((i) => i.group!))];
  if (p.railFolded)
    return (
      <aside class="pw-rail is-folded">
        <button title="Show what is running" aria-label="Show what is running" aria-expanded={false} onClick={() => p.foldRail(false)}>
          <Icon p={p} name="panel-right-open" />
          {live.map((i) => <span key={i.key} class={`pw-dot is-${i.tone}`} title={i.title} />)}
        </button>
      </aside>
    );
  return (
    <aside class="pw-rail">
      <div class="pw-top">
        <h2>Running</h2>
        <span class="pw-mid">last hour</span>
        <button class="pw-icon-btn" title="Fold this column" aria-label="Fold the running column" aria-expanded={true} onClick={() => p.foldRail(true)}>
          <Icon p={p} name="panel-right-close" />
        </button>
      </div>
      <div class="pw-rail-list">
        {live.length ? null : <p class="pw-nothing">No session is running</p>}
        {groups.map((g) => (
          <div key={g} class="pw-rail-group">
            <h3 data-flip={`rail|g:${g}`}>{g}</h3>
            {live.filter((i) => i.group === g).map((i) => <RailRow key={i.key} p={p} i={i} late={late} />)}
          </div>
        ))}
        {quiet.length ? (
          <button class="pw-group-head" aria-expanded={open} onClick={() => p.toggleFold("rail:quiet", !open)}>
            <Icon p={p} name="chevron-right" />
            Quiet
            <Count n={quiet.length} />
          </button>
        ) : null}
        {open ? quiet.map((i) => <RailRow key={i.key} p={p} i={i} late={late} />) : null}
      </div>
    </aside>
  );
}

function RailRow({ p, i, late, list = "rail" }: { p: Panel; i: Item; late: number; list?: string }): JSX.Element {
  const r = i.run!;
  const openable = p.canOpen(r);
  return (
    <div class={`pw-run is-${i.tone}${p.sel === i.key ? " is-on" : ""}`} data-key={i.key} data-flip={`${list}|${i.key}`} data-morph={`rail-${i.key}`}>
      <button class="pw-run-main" title={r.action} onClick={() => p.select(i.key)} onDblClick={() => openable && p.goto(r.id)}>
        <span class={`pw-dot is-${i.tone}`} />
        <span class="pw-run-name pw-one">
          <SiteIcon p={p} run={r} />
          {i.title}
        </span>
        <Bars r={r} late={late} />
        <span class="pw-run-doing pw-one">{[i.sub, r.device ? `on ${r.device}` : ""].filter(Boolean).join(" · ")}</span>
      </button>
      {openable ? (
        <button class="pw-run-go" title={p.openHint(r)} aria-label={p.openHint(r)} onClick={() => p.goto(r.id)}>
          <Icon p={p} name="arrow-up-right" />
        </button>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ narrow: one thing at a time

function Narrow({ p }: { p: Panel }): JSX.Element {
  return (
    <div class="pw-frame is-one">
      {p.sel ? (
        <main class="pw-main">
          <Detail p={p} k={p.sel} />
        </main>
      ) : p.view === "machines" ? (
        <>
          <div class="pw-top">
            <button class="pw-icon-btn" aria-label="Back" title="Back" onClick={() => p.setView("you")}>
              <Icon p={p} name="arrow-left" />
            </button>
            <h2 class="pw-one">Machines</h2>
          </div>
          <Machines p={p} />
        </>
      ) : (
        <>
          <div class="pw-top">
            <Switch p={p} />
            <Tools p={p} />
          </div>
          <Trouble p={p} />
          {p.view === "past" ? <PastHead p={p} /> : p.view === "project" || p.view === "replies" ? <ListHead p={p} /> : null}
          <List p={p} view={p.view} />
          <Nav p={p} short />
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ the board

const COLUMNS = ["you", "running", "waiting", "done"] as const;
const COLUMN_WORD = { you: "Needs you", running: "Running", waiting: "Waiting on others", done: "Done today" };
const FEW = 4;

function Board({ p }: { p: Panel }): JSX.Element {
  const s = p.snapshot!;
  const you = p.items("you");
  const todo = p.items("todo").filter((i) => !i.tucked);
  const { lines, quiet } = boardLines(you, todo, s, p.nameOf);
  const late = lateBy(p);
  return (
    <div class="pw-frame is-board">
      <div class="pw-top">
        <Switch p={p} />
        <Tools p={p} />
      </div>
      <div class="pw-board" inert={!!p.sel}>
        <Trouble p={p} />
        <header class="pw-sum">
          <div>
            <h1>
              {you.length ? (
                <>
                  <Count n={you.length} />
                  {` thing${you.length === 1 ? " needs" : "s need"} you`}
                </>
              ) : (
                "Nothing needs you"
              )}
            </h1>
            <p class="pw-mid">{running(p)}</p>
            {todo.length ? (
              <button class="pw-todos" title="Show what only you can do and nothing waits on" onClick={() => p.openTodos()}>
                <Icon p={p} name="list-checks" />
                {`${todo.length} to do`}
              </button>
            ) : null}
          </div>
          {p.size === "narrow" ? null : <Lanes p={p} slim />}
        </header>
        <div class="pw-cols">
          <div class="pw-colhead" aria-hidden="true">
            <span />
            {COLUMNS.map((c) => (
              <span key={c}>
                {c === "you" || c === "running" ? <span class={`pw-dot is-${c === "you" ? "you" : "go"}`} /> : null}
                {COLUMN_WORD[c]}
                <Count n={lines.reduce((n, l) => n + l[c].length, 0)} />
              </span>
            ))}
          </div>
          {lines.map((l) => (
            <section key={l.project} class="pw-boardline" data-project={l.project} aria-label={l.project}>
              <button class="pw-boardname" title={`Show ${l.project} in the inbox`} onClick={() => p.openProject(l.project)}>
                {l.project}
              </button>
              {COLUMNS.map((c) => {
                const name = `board:${l.project}:${c}`;
                const all = c === "you" || c === "running" || !!p.folds.get(name);
                const list = all ? l[c] : l[c].slice(0, FEW);
                return (
                  <div key={c} class={`pw-cell is-${c}`} data-col={c}>
                    {list.map((i) => <Tile key={i.key} p={p} i={i} col={c} late={late} />)}
                    {l[c].length > FEW && c !== "you" && c !== "running" ? <More p={p} name={name} n={l[c].length} /> : null}
                    {c === "you" ? <Todos p={p} l={l} late={late} /> : null}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
        {quiet.length ? <p class="pw-quiet">{`Quiet: ${quiet.join(", ")}`}</p> : null}
      </div>
      {p.sel ? (
        <div class="pw-over" onClick={(e) => e.target === e.currentTarget && p.back()}>
          <Detail p={p} k={p.sel} />
        </div>
      ) : null}
    </div>
  );
}

/** Unfolds a cell that shows only its first few. */
function More({ p, name, n }: { p: Panel; name: string; n: number }): JSX.Element {
  const all = !!p.folds.get(name);
  return (
    <button class="pw-more" onClick={() => p.toggleFold(name, !all)}>
      {all ? "Show fewer" : `${n - FEW} more`}
    </button>
  );
}

/** A project's to-dos, under what needs the human now and quieter than it. */
function Todos({ p, l, late }: { p: Panel; l: BoardLine; late: number }): JSX.Element {
  const name = `board:${l.project}:todo`;
  return (
    <>
      {(p.folds.get(name) ? l.todo : l.todo.slice(0, FEW)).map((i) => (
        <Tile key={i.key} p={p} i={i} col="todo" late={late} />
      ))}
      {l.todo.length > FEW ? <More p={p} name={name} n={l.todo.length} /> : null}
    </>
  );
}

function Tile({ p, i, col, late }: { p: Panel; i: Item; col: (typeof COLUMNS)[number] | "todo"; late: number }): JSX.Element {
  return (
    <button class={`pw-tile in-${col} is-${i.tone}${i.unseen ? " is-unseen" : ""}`} data-key={i.key} data-flip={`board-${col}|${i.key}`} data-morph={p.sel === i.key ? undefined : i.key} data-unseen={i.unseen ? i.pr!.key : undefined} onClick={() => p.select(i.key)}>
      <span class="pw-tile-title">{i.title}</span>
      {col === "done" ? null : (
        <span class="pw-tile-foot">
          {col === "you" ? <b class="pw-do">{i.verb}</b> : col === "todo" ? <b>{i.group ? "Assigned" : "To do"}</b> : <span class={`pw-dot is-${i.tone}`} />}
          <span class="pw-one">{[i.num, i.sub].filter(Boolean).join(" ")}</span>
          {col === "running" ? <Bars r={i.run!} late={late} /> : <Age at={i.at} />}
        </span>
      )}
    </button>
  );
}
