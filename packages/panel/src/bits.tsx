/** Small pieces the lists and the detail share. */
import type { ComponentChildren, JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { siteForPr, siteForRun } from "../../../src/core/sites.js";
import type { Panel } from "./panel";
import { still } from "./motion";
import { stretches } from "./model";
import { refPieces, type RefContext } from "./refs";
import { runLabel } from "./runTitle";
import { ago } from "./tree";
import type { Card, PrView, Run } from "./types";

export function Icon({ p, name, cls = "", title }: { p: Panel; name: string; cls?: string; title?: string }): JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => p.host.icon(ref.current!, name), [name]);
  return <span ref={ref} class={`pw-icon ${cls}`} title={title} aria-hidden="true" />;
}

/** Markdown an agent wrote, drawn by the host. Drawn again only when the text changes. */
export function Md({ p, text, cls = "" }: { p: Panel; text: string; cls?: string }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => p.host.renderMarkdown(text, ref.current!), [text]);
  return <div ref={ref} class={`markdown-rendered ${cls}`} />;
}

export function Age({ at, now = Date.now(), title }: { at?: string; now?: number; title?: string }): JSX.Element | null {
  if (!at) return null;
  return (
    <time class="pw-age" title={title ?? new Date(at).toLocaleString()}>
      {ago(at, now)}
    </time>
  );
}

/** A count whose new value rolls in: up when it grew, down when it shrank. */
export function Count({ n, cls = "" }: { n: number; cls?: string }): JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  const was = useRef(n);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (was.current !== n && !still() && typeof el.animate === "function") {
      const y = n > was.current ? "70%" : "-70%";
      el.animate([{ transform: `translateY(${y})`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 320, easing: "cubic-bezier(.2,.9,.25,1.15)" });
    }
    was.current = n;
  }, [n]);
  return (
    <span class={`pw-count ${cls}`}>
      <span ref={ref}>{n}</span>
    </span>
  );
}

/** A service's own icon, when the host found one; nothing otherwise. */
export function SiteIcon({ p, run, pr }: { p: Panel; run?: Run; pr?: Pick<PrView, "url" | "repo"> }): JSX.Element | null {
  const url = p.siteIcon(run ? siteForRun(run) : pr ? siteForPr(pr as PrView) : undefined);
  return url ? <img class="pw-site" src={url} alt="" draggable={false} /> : null;
}

/** A session's name, with the work it claimed beside it when both are shown. */
export function RunName({ p, r }: { p: Panel; r: Run }): JSX.Element {
  const l = runLabel(r, p.runTitles);
  return (
    <>
      <span class="pw-name-main">{l.main}</span>
      {l.work ? <span class="pw-name-work">{l.work}</span> : null}
    </>
  );
}

/** Fifteen bars of four minutes each: when a run worked in the last hour, the last one alive while it does. */
export function Bars({ r, late }: { r: Run; late: number }): JSX.Element {
  const on = new Set((r.activity ?? []).map((m) => Math.floor((m + late) / 4)));
  return (
    <span class="pw-bars" aria-hidden="true">
      {Array.from({ length: 15 }, (_, i) => 14 - i).map((k) => (
        <i key={k} class={`${on.has(k) ? "is-on" : ""}${k === 0 && r.state === "working" ? " is-now" : ""}`} />
      ))}
    </span>
  );
}

/** A lane of the timeline: the minutes a run worked, as stretches along the last `span` minutes. */
export function Lane({ activity, state, span, late }: { activity?: number[]; state: Run["state"]; span: number; late: number }): JSX.Element {
  const live = state === "working" || state === "waiting";
  const bad = state === "stalled" || state === "failed";
  return (
    <span class="pw-lane" aria-hidden="true">
      {stretches(activity, late, span).map(([oldest, newest], i) => (
        <i
          key={i}
          class={i === 0 && newest <= 1 && live ? "is-live" : i === 0 && bad ? "is-bad" : ""}
          style={{ left: `${((span - 1 - oldest) / span) * 100}%`, width: `${((oldest - newest + 1) / span) * 100}%` }}
        />
      ))}
    </span>
  );
}

/** What a card's `#12` and `repo#12` resolve against. */
export function refContext(p: Panel, c: Card): RefContext {
  const s = p.snapshot;
  const known = [...(s?.prs ?? []), ...(s?.issues ?? [])].map((x) => ({ key: x.key, url: x.url, title: x.title }));
  return { repo: c.repo, repos: s?.repos, known };
}

/** Plain text with issue and pull request numbers as links that open in the browser. */
export function RefText({ p, text, c }: { p: Panel; text: string; c: Card }): JSX.Element {
  return (
    <>
      {refPieces(text, refContext(p, c)).map((x, i) =>
        typeof x === "string" ? (
          x
        ) : (
          <a
            key={i}
            class="pw-num"
            href={x.url}
            title={x.title ? `${x.title}\n${x.url}` : x.url}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              p.backend.open(x.url);
            }}
          >
            {x.text}
          </a>
        ),
      )}
    </>
  );
}

/** A link that opens somewhere else, with the host's menu on a right click. */
export function Out({ p, url, cls = "", title, children, onOpen }: { p: Panel; url: string; cls?: string; title?: string; children: ComponentChildren; onOpen?: () => void }): JSX.Element {
  return (
    <a
      class={cls}
      href={url}
      title={title ?? `Open ${url}`}
      onClick={(e) => {
        e.preventDefault();
        p.backend.open(url);
        onOpen?.();
      }}
      onContextMenu={(e) => {
        if (!p.backend.targetMenu) return;
        e.preventDefault();
        p.backend.targetMenu(url);
      }}
    >
      {children}
    </a>
  );
}

/** Minutes the snapshot is behind now, which the lanes slide by. */
export function lateBy(p: Panel, now = Date.now()): number {
  return p.snapshot ? Math.max(0, Math.floor((now - Date.parse(p.snapshot.generatedAt)) / 60_000)) : 0;
}
