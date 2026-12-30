/** The reading side: one card, pull request, session or notice in full, with what to do about it. */
import type { ComponentChildren, JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { canOpenExchange } from "../../../src/core/exchanges.js";
import { cardStart, isLeft, isReview, projectOf } from "../../../src/core/needs.js";
import { settingsFull, settingsLine } from "../../../src/core/model.js";
import { inboxReason, newsWords } from "../../../src/core/words.js";
import { Age, Icon, Lane, lateBy, Md, Out, refContext, RefText, RunName } from "./bits";
import { ChatPane } from "./chat";
import { basename, isMedia, isSound, stripFrontmatter, URL_RE } from "./files";
import { buildMedia, lightChoice, openView } from "./gallery";
import { splitInlineList } from "./inlineList";
import { doing, newsOf, NONE, noAnswer, noteOf, prWait, reachable, same, under, waitingFor } from "./model";
import { level, tilt } from "./motion";
import { type Draft, type Panel, said } from "./panel";
import { linkRefs, plainLinks } from "./refs";
import { Sounds } from "./sounds";
import { Timeline } from "./timeline";
import { clean } from "./tree";
import type { Card, CardRound, Comment, DeployView, Exchange, InboxThread, IssueView, NewsItem, PrView, Reply, Run } from "./types";

/** How much of an approval shows before its details, and how many preview lines show folded. */
const ACTION_CHARS = 160;
const PREVIEW_LINES = 10;

const STATE: Record<Run["state"], string> = { working: "Working", waiting: "Waiting for a job", idle: "Idle", done: "Done", stalled: "Stopped", failed: "Failed", unknown: "Unknown" };

export function Detail({ p, k }: { p: Panel; k: string }): JSX.Element {
  const s = p.snapshot!;
  const at = k.indexOf(":");
  const kind = k.slice(0, at);
  const id = k.slice(at + 1);
  let body: JSX.Element | null = null;
  if (kind === "card") {
    const c = p.card(id);
    body = c ? <CardDetail p={p} c={c} /> : null;
  } else if (kind === "pr") {
    const pr = s.prs?.find((x) => x.key === id);
    body = pr ? <PrDetail p={p} pr={pr} /> : <NewsDetail p={p} k={id} />;
  } else if (kind === "run") {
    const r = s.runs.find((x) => x.id === id) ?? s.runs.find((x) => same(x.id, id)) ?? (p.held?.id === id ? p.held : undefined);
    body = r ? <RunDetail p={p} r={r} /> : null;
  } else if (kind === "deploy") {
    const d = s.deploys?.find((x) => x.key === id);
    body = d ? <DeployDetail p={p} d={d} /> : null;
  } else if (kind === "inbox") {
    const t = s.inbox?.find((x) => x.key === id);
    body = t ? <ThreadDetail p={p} t={t} /> : null;
  } else if (kind === "issue") {
    const i = s.issues?.find((x) => x.key === id);
    body = i ? <IssueDetail p={p} i={i} /> : null;
  } else if (kind === "said") {
    const x = s.exchanges?.find((y) => y.id === id);
    body = x ? <ExchangeDetail p={p} x={x} /> : null;
  } else if (kind === "news") body = <NewsDetail p={p} k={id} />;
  return (
    <section key={k} class={`pw-detail ${p.dir > 0 ? "from-below" : "from-above"}${p.busy.has(k) ? " is-busy" : ""}`} data-morph={p.layout === "board" || p.size === "narrow" ? k : undefined} aria-label="Details">
      {p.size === "narrow" || p.layout === "board" ? (
        <div class="pw-top pw-backbar">
          <button class="pw-back" onClick={() => p.back()}>
            <Icon p={p} name={p.layout === "board" ? "x" : "chevron-left"} />
            <span>{p.layout === "board" ? "Close" : "Back"}</span>
          </button>
        </div>
      ) : null}
      {body ?? (
        <div class="pw-head2">
          <h1>This is done</h1>
          <p class="pw-mid">It is no longer in the lists.</p>
        </div>
      )}
    </section>
  );
}

function Head({ crumb, title, children }: { crumb: ComponentChildren; title: ComponentChildren; children?: ComponentChildren }): JSX.Element {
  return (
    <header class="pw-head2">
      <div class="pw-wrap">
        <div class="pw-crumb">{crumb}</div>
        <h1>{title}</h1>
        {children}
      </div>
    </header>
  );
}

const Body = ({ children }: { children: ComponentChildren }) => (
  <div class="pw-body">
    <div class="pw-wrap">{children}</div>
  </div>
);
const Foot = ({ children }: { children: ComponentChildren }) => (
  <footer class="pw-foot">
    <div class="pw-wrap">{children}</div>
  </footer>
);

function Facts({ rows }: { rows: ([ComponentChildren, string, string?] | false | undefined | "")[] }): JSX.Element {
  return (
    <dl class="pw-facts">
      {rows.map((r, i) =>
        r ? (
          <div key={i} class={r[2] ?? ""}>
            <dt>{r[1]}</dt>
            <dd>{r[0]}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

/** The session behind something, by name; opens it. */
function Owner({ p, id, name }: { p: Panel; id: string; name?: string }): JSX.Element {
  return (
    <a
      class="pw-owner"
      href="#"
      title="Open this session"
      onClick={(e) => {
        e.preventDefault();
        p.goto(id);
      }}
    >
      {name ?? id.slice(0, 8)}
    </a>
  );
}

// ------------------------------------------------------------------ cards

/** A choice as its name and what comes with it: "Octagon: a cage and people" reads as two parts. */
export function splitOption(o: string): [string, string] {
  const m = /^(.{1,48}?)(?::\s+|\. )(.+)$/s.exec(o);
  return m && !/https?$/.test(m[1]!) ? [m[1]!, m[2]!] : [o, ""];
}

/** The one picture each choice has, when at least two have one: then the choices are the pictures. */
function choicePictures(c: Card): Map<number, string> | undefined {
  if (!c.options?.length || !c.media?.options || c.media.compare?.length) return undefined;
  const away = new Set(c.missing ?? []);
  const by = new Map<number, string>();
  for (const [i, f] of (c.attach ?? []).entries()) {
    const n = c.media.options[i];
    if (!n || !isMedia(f) || away.has(f)) continue;
    if (by.has(n) || /\.(mp4|mov|m4v|webm)$/i.test(f)) return undefined;
    by.set(n, f);
  }
  return by.size >= 2 ? by : undefined;
}

function CardDetail({ p, c }: { p: Panel; c: Card }): JSX.Element {
  const s = p.snapshot!;
  const box = useRef<HTMLDivElement>(null);
  const left = isLeft(c, s);
  // the human's turn, or an agent left it and they may say more
  const open = c.status === "open" || left;
  const away = p.elsewhere(c);
  const run = c.session ? s.runs.find((r) => r.id === c.session) : undefined;
  const opens = !!c.session && (!away || (!!run && p.canOpen(run)));
  const who = c.from ?? (c.session ? `session ${c.session.slice(0, 8)}` : "");
  const pictures = open ? choicePictures(c) : undefined;
  const start = cardStart(c);
  const missing = new Set(c.missing ?? []);
  const shownAsChoice = new Set(pictures?.values() ?? []);
  const allMedia = (c.attach ?? []).filter((f) => isMedia(f) && !missing.has(f));
  const media = allMedia.filter((f) => !shownAsChoice.has(f));
  const sounds = (c.attach ?? []).filter((f) => isSound(f) && !missing.has(f));
  const files = (c.attach ?? []).filter((f) => !(isMedia(f) || isSound(f)) || missing.has(f));
  const last = c.rounds?.at(-1);
  // what is new on a card that came back reads after what the human said to it; with the agent, its notes follow the answer
  const talk = [...(open && last ? wordsOf(last) : []), ...c.comments].sort((a, b) => a.at.localeCompare(b.at));
  const talking = talk.length ? <Talk p={p} c={c} talk={talk} /> : null;
  const early = !!last || c.status !== "open";
  const md = (t: string) => linkRefs(splitInlineList(t), refContext(p, c));
  const light = (n: number | undefined) => lightChoice(box.current, n);
  return (
    <div class="pw-card" ref={box} data-card-id={c.id}>
      <Head
        crumb={
          <>
            <b>{c.project}</b>
            {c.task ? <span>{c.task}</span> : null}
            {who || away ? (
              opens ? (
                <a
                  class="pw-owner"
                  href="#"
                  title={away ? `Asked on ${away}. Open this session through Remote Control and copy a line about ${c.id} to paste there` : `Open this session and copy a line about ${c.id} to paste there`}
                  onClick={(e) => {
                    e.preventDefault();
                    p.goto(c.id, `Opened ${who}. A line about ${c.id} is on your clipboard; paste it to talk about this card.`);
                  }}
                >
                  {[who, away ? `on ${away}` : ""].filter(Boolean).join(" ")}
                </a>
              ) : (
                <span>{[who, away ? `on ${away}` : ""].filter(Boolean).join(" ")}</span>
              )
            ) : null}
            <Age at={start} title={start === c.openedAt ? `Opened ${new Date(c.openedAt).toLocaleString()}` : `First came up ${new Date(start).toLocaleDateString()}, card opened ${new Date(c.openedAt).toLocaleString()}`} />
            {c.rounds ? <span class="pw-round-n">{`Round ${c.rounds.length + 1}`}</span> : null}
            <CardId p={p} id={c.id} />
          </>
        }
        title={<RefText p={p} text={c.title} c={c} />}
      />
      <Body>
        {c.unrouted && c.kind !== "todo" ? <LeadPicker p={p} project={c.project} waits={c.status === "answered" ? "your answer" : "an answer"} /> : null}
        {c.status !== "open" ? <Outcome p={p} c={c} left={left} /> : null}
        {early ? talking : null}
        {c.body ? <Md p={p} text={md(c.body)} cls="pw-md" /> : null}
        {c.action ? <Action p={p} c={c} /> : null}
        {c.preview ? <Preview p={p} c={c} /> : null}
        {c.look ? (
          <div class="pw-look">
            <span class="pw-look-label">Look at</span>
            <Md p={p} text={md(c.look)} cls="pw-md" />
          </div>
        ) : null}
        {files.length || c.previewFile || c.open?.length ? (
          <div class="pw-refs">
            {c.previewFile ? <FileButton p={p} f={c.previewFile} icon="file" hint="Open the file the preview came from" /> : null}
            {(c.open ?? []).map((f) => (missing.has(f) ? <MissingButton key={f} p={p} c={c} f={f} /> : <FileButton key={f} p={p} f={f} icon="external-link" primary />))}
            {files.map((f) => (missing.has(f) ? <MissingButton key={f} p={p} c={c} f={f} /> : <FileButton key={f} p={p} f={f} />))}
          </div>
        ) : null}
        {sounds.length ? <Sounds p={p} card={c} files={sounds} instead={(f) => <FileButton p={p} f={f} />} /> : null}
        {/* what the human picks from comes before what is there to compare it with */}
        {pictures ? <Pictures p={p} c={c} by={pictures} among={allMedia} /> : null}
        {media.length ? <Gallery p={p} c={c} files={media} among={pictures ? allMedia : undefined} /> : null}
        {early ? null : talking}
        {c.rounds ? <Rounds p={p} c={c} /> : null}
      </Body>
      {open ? <ReplyBar p={p} c={c} choices={!pictures} light={light} /> : null}
    </div>
  );
}

interface Said {
  key: string;
  at: string;
  by: string;
  text: string;
}

/** What the human answered on a round, as they would have said it. */
function wordsOf(r: Pick<CardRound, "options" | "answers">): (Said | Comment)[] {
  return r.answers
    .filter((a) => a.by === "human" && !a.late)
    .map((a) => {
      const chose = a.choice !== undefined ? `${a.choice}  ${splitOption(r.options?.[a.choice - 1] ?? "")[0]}` : "";
      return { key: `answer${a.at}`, at: a.at, by: "human", text: [chose, a.comment].filter(Boolean).join("\n") };
    })
    .filter((a) => a.text);
}

function Talk({ p, c, talk }: { p: Panel; c: Card; talk: (Said | Comment)[] }): JSX.Element {
  return (
    <div class="pw-talk">
      {talk.map((m) => (
        <div key={"key" in m ? m.key : `${m.by}${m.at}`} class={m.by === "human" ? "is-human" : "is-agent"}>
          <RefText p={p} text={m.text} c={c} />
        </div>
      ))}
    </div>
  );
}

/** What the card was before it came back, newest first and folded: its pictures, choices and answers. */
function Rounds({ p, c }: { p: Panel; c: Card }): JSX.Element {
  return (
    <div class="pw-rounds">
      {c.rounds!
        .map((r, i) => {
          const key = `round:${c.id}:${i}`;
          const open = !!p.folds.get(key);
          return (
            <section key={key}>
              <button class="pw-round-head" aria-expanded={open} onClick={() => p.toggleFold(key, !open)}>
                <Icon p={p} name="chevron-right" />
                <b>{`Round ${i + 1}`}</b>
                <Age at={r.at} />
              </button>
              {open ? <Round p={p} c={c} r={r} /> : null}
            </section>
          );
        })
        .reverse()}
    </div>
  );
}

function Round({ p, c, r }: { p: Panel; c: Card; r: CardRound }): JSX.Element {
  const missing = new Set(c.missing ?? []);
  const media = (r.attach ?? []).filter((f) => isMedia(f) && !missing.has(f));
  const sounds = (r.attach ?? []).filter((f) => isSound(f) && !missing.has(f));
  const files = [...(r.attach ?? []).filter((f) => !media.includes(f) && !sounds.includes(f)), ...(r.open ?? [])];
  const chosen = r.answers.find((a) => a.by === "human" && a.choice !== undefined && !a.late)?.choice;
  const talk = [...wordsOf(r), ...r.comments].sort((a, b) => a.at.localeCompare(b.at));
  // what the human attached to an answer
  const shown = r.answers.flatMap((a) => a.attach ?? []);
  return (
    <div class="pw-round">
      {r.title !== c.title ? <h2>{r.title}</h2> : null}
      {r.body && r.body !== c.body ? <Md p={p} text={linkRefs(splitInlineList(r.body), refContext(p, c))} cls="pw-md" /> : null}
      {r.action ? <code>{r.action}</code> : null}
      {media.length ? <Gallery p={p} c={{ ...c, ...r }} files={media} /> : null}
      {sounds.length ? <Sounds p={p} card={r} files={sounds} instead={(f) => <FileButton p={p} f={f} />} /> : null}
      {files.length ? <div class="pw-refs">{files.map((f) => (missing.has(f) ? <MissingButton key={f} p={p} c={c} f={f} /> : <FileButton key={f} p={p} f={f} />))}</div> : null}
      {r.options?.length ? (
        <ol class="pw-round-options">
          {r.options.map((o, i) => (
            <li key={i} class={chosen === i + 1 ? "is-chosen" : ""}>
              {splitOption(o)[0]}
            </li>
          ))}
        </ol>
      ) : null}
      {talk.length ? <Talk p={p} c={c} talk={talk} /> : null}
      <Attached p={p} files={shown} />
    </div>
  );
}

/** What the human attached to an answer. */
function Attached({ p, files }: { p: Panel; files: string[] }): JSX.Element {
  const media = files.filter(isMedia);
  const sounds = files.filter(isSound);
  const rest = files.filter((f) => !isMedia(f) && !isSound(f));
  return (
    <>
      {rest.length ? <div class="pw-refs">{rest.map((f) => <FileButton key={f} p={p} f={f} />)}</div> : null}
      {sounds.length ? <Sounds p={p} files={sounds} instead={(f) => <FileButton p={p} f={f} />} /> : null}
      {media.length ? <Gallery p={p} files={media} /> : null}
    </>
  );
}

/** A card's id, as agents name it in chat. A click copies the whole of it. */
function CardId({ p, id }: { p: Panel; id: string }): JSX.Element {
  return (
    <button
      class="pw-card-id"
      title={`Card ${id}. Click to copy the id`}
      onClick={() =>
        void navigator.clipboard.writeText(id).then(
          () => p.host.notice(`Copied ${id}`),
          () => p.host.notice(`Could not copy ${id}`),
        )
      }
    >
      {p.shortId(id)}
    </button>
  );
}

/** What became of a card: the answer, and whether someone gets it. */
function Outcome({ p, c, left }: { p: Panel; c: Card; left: boolean }): JSX.Element {
  const mine = c.answers.filter((x) => x.by === "human");
  return (
    <div class={`pw-outcome${c.dismissed ? " is-dismissed" : ""}`}>
      {mine.map((a) => {
        const [name] = a.choice !== undefined ? splitOption(c.options?.[a.choice - 1] ?? "") : [""];
        const away = p.elsewhere(a);
        return (
          <div key={a.seq} class={a.late ? "pw-answer is-late" : "pw-answer"}>
            <Icon p={p} name="check" />
            <div>
              {a.choice !== undefined ? <b>{`${a.choice}  ${name}`}</b> : null}
              {a.comment ? <p>{a.comment}</p> : null}
              {a.late ? <small>{`Not used: answered${away ? ` on ${away}` : ""} at the same time as the answer above. The earlier one stands.`}</small> : away ? <small>{`Answered on ${away}`}</small> : null}
              <Attached p={p} files={a.attach ?? []} />
            </div>
          </div>
        );
      })}
      {c.closeNote || c.dismissed ? <p class="pw-close-note">{c.closeNote ?? "Dismissed without an answer"}</p> : null}
      {left ? <p class="pw-delivery">The agent stopped without closing this card or bringing it back. Write to it again, or dismiss the card.</p> : null}
      {c.status === "answered" && !left && !c.unrouted && !noteOf(c) && !waitingFor(c, p.snapshot?.listeners ?? []).length ? <p class="pw-delivery">No agent is waiting. It gets your answer on its next turn.</p> : null}
    </div>
  );
}

/** What runs if the human says yes: one line, the whole of it under a fold. */
function Action({ p, c }: { p: Panel; c: Card }): JSX.Element {
  const action = c.action ?? "";
  const first = action.split("\n")[0] ?? "";
  const short = first.length > ACTION_CHARS ? `${first.slice(0, ACTION_CHARS).trimEnd()}…` : first;
  const key = `action:${c.id}`;
  return (
    <div class="pw-action">
      <span class="pw-look-label">{`Runs if you say yes${c.changedAt ? `, changed ${new Date(c.changedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}`}</span>
      <code>{p.folds.get(key) ? action : short}</code>
      {short !== action ? (
        <button class="pw-more" onClick={() => p.toggleFold(key, !p.folds.get(key))}>
          {p.folds.get(key) ? "Show less" : "Show all"}
        </button>
      ) : null}
    </div>
  );
}

function Preview({ p, c }: { p: Panel; c: Card }): JSX.Element {
  const text = c.preview ?? "";
  const markdown = /\.(md|markdown)$/i.test(c.previewFile ?? "") || /^---\r?\n/.test(text);
  const shown = markdown ? stripFrontmatter(text) : text;
  const long = shown.split("\n").length > PREVIEW_LINES;
  const key = `preview:${c.id}`;
  const open = !!p.folds.get(key);
  return (
    <div class={`pw-preview${long && !open ? " is-cut" : ""}`}>
      {markdown ? <Md p={p} text={shown} cls="pw-md" /> : <pre>{shown}</pre>}
      {long ? (
        <button class="pw-more" onClick={() => p.toggleFold(key, !open)}>
          {open ? "Show less" : "Show all"}
        </button>
      ) : null}
    </div>
  );
}

function FileButton({ p, f, icon, hint, primary }: { p: Panel; f: string; icon?: string; hint?: string; primary?: boolean }): JSX.Element {
  return (
    <button
      class={`pw-ref${primary ? " is-open" : ""}`}
      title={hint ? `${hint}: ${f}` : `Open ${f}`}
      onClick={() => p.backend.open(f)}
      onContextMenu={(e) => {
        if (!p.backend.targetMenu) return;
        e.preventDefault();
        p.backend.targetMenu(f);
      }}
    >
      <Icon p={p} name={icon ?? (URL_RE.test(f) ? "link" : "paperclip")} />
      <span>{basename(f)}</span>
    </button>
  );
}

/**
 * A file the card names that this machine does not have. One outside the folders kept in step stays
 * on the machine that asked, so it says where it is rather than that it is on its way.
 */
function MissingButton({ p, c, f }: { p: Panel; c: Card; f: string }): JSX.Element {
  const there = c.away?.includes(f) && c.dev ? c.dev : undefined;
  return (
    <button
      class="pw-ref is-missing"
      title={there ? `${f}\nOnly on ${there}: it is outside the shared folder, so it does not come here. Open it on ${there}.` : `${f}\nNot on this machine yet. A sync tool or cloud drive may still be bringing it, or it is only on the machine that asked.`}
      onClick={() =>
        p.host.notice(there ? `${basename(f)} is only on ${there}, outside the shared folder. Open it there; Copy takes its path.` : `${basename(f)} is not on this machine yet. If it is still syncing, it opens once it arrives. Copy takes the whole of what the card names.`, f)
      }
    >
      <Icon p={p} name={there ? "monitor" : "cloud-off"} />
      <span>{there ? `${basename(f)} · on ${there}` : `${basename(f)} · not on this machine yet`}</span>
    </button>
  );
}

/** The pictures and videos of a card; built once, and again only when the files change. The viewer goes through `among`. */
function Gallery({ p, c, files, among }: { p: Panel; c?: Card; files: string[]; among?: string[] }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const sig = JSON.stringify([files, c?.media]);
  useLayoutEffect(() => {
    const row = ref.current!;
    row.className = "pw-media";
    row.replaceChildren();
    buildMedia(p.gallery, files, row, c, among);
  }, [sig]);
  return <div ref={ref} />;
}

/**
 * The choices as pictures: the button under a picture answers, a press on the picture shows it
 * large, and from there every other picture of the card, such as how it looked before.
 */
function Pictures({ p, c, by, among }: { p: Panel; c: Card; by: Map<number, string>; among: string[] }): JSX.Element {
  const [ratio, setRatio] = useState(1.6);
  const rest = c.options!.map((_, i) => i + 1).filter((n) => !by.has(n));
  return (
    <>
      <div class="pw-pictures" style={{ "--ar": String(ratio), "--n": String(by.size) }}>
        {[...by].sort((a, b) => a[0] - b[0]).map(([n, f]) => (
          <div key={n} class={`pw-picture${c.recommend === n ? " is-recommended" : ""}`} onPointerMove={tilt} onPointerLeave={level}>
            <Picture
              p={p}
              f={f}
              label={splitOption(c.options![n - 1]!)[0]}
              onSize={(r) => n === Math.min(...by.keys()) && setRatio(Math.min(2.2, Math.max(0.62, r)))}
              onOpen={() => openView(p.gallery, among, f, c)}
            />
            <Choice p={p} c={c} n={n} />
          </div>
        ))}
      </div>
      {rest.length ? (
        <div class="pw-options">
          {rest.map((n) => (
            <Choice key={n} p={p} c={c} n={n} />
          ))}
        </div>
      ) : null}
    </>
  );
}

function Picture({ p, f, label, onSize, onOpen }: { p: Panel; f: string; label: string; onSize: (ratio: number) => void; onOpen: () => void }): JSX.Element {
  const [src, setSrc] = useState(p.gallery.urls.get(f));
  useLayoutEffect(() => {
    if (src) return;
    let on = true;
    void p.backend.mediaUrl(f).then((url) => {
      if (!url) return;
      p.gallery.urls.set(f, url);
      if (on) setSrc(url);
    });
    return () => {
      on = false;
    };
  }, [f]);
  return (
    <button class="pw-picture-frame" title={`View ${label} larger`} aria-label={`View ${label} larger`} onClick={onOpen}>
      {src ? <img src={src} alt={label} draggable={false} onLoad={(e) => onSize(e.currentTarget.naturalWidth / Math.max(1, e.currentTarget.naturalHeight))} /> : null}
      <span class="pw-picture-larger">
        <Icon p={p} name="maximize-2" />
        View larger
      </span>
    </button>
  );
}

/** One choice. A press answers the card with it (and the note, if one is written). */
function Choice({ p, c, n, light }: { p: Panel; c: Card; n: number; light?: (n: number | undefined) => void }): JSX.Element {
  const [name, rest] = splitOption(c.options![n - 1]!);
  const pressed = p.pressed?.card === c.id && p.pressed.choice === n;
  return (
    <button
      class={`pw-option${c.recommend === n ? " is-recommended" : ""}${p.armed === n ? " is-armed" : ""}${pressed ? " is-pressed" : ""}`}
      data-choice={n}
      disabled={p.busy.has(`card:${c.id}`)}
      onPointerDown={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty("--px", `${e.clientX - r.left}px`);
        e.currentTarget.style.setProperty("--py", `${e.clientY - r.top}px`);
      }}
      onMouseEnter={() => light?.(n)}
      onMouseLeave={() => light?.(undefined)}
      onFocus={() => light?.(n)}
      onBlur={() => light?.(undefined)}
      onClick={(e) => void p.send(c, { choice: n }, e.currentTarget)}
    >
      <span class="pw-option-n">{pressed ? <Icon p={p} name="check" /> : n}</span>
      <span class="pw-option-text">
        <b>{name}</b>
        {rest ? <span>{rest}</span> : null}
      </span>
      {c.recommend === n ? <span class="pw-option-rec">Recommended</span> : null}
    </button>
  );
}

/** The answer bar may take this much of a card's height before its choices fold. */
const FOOT_SHARE = 0.45;
/** Choices shorter than this part of a card's height need no button to fold them. */
const SMALL_SHARE = 0.2;

/**
 * The choices under a card. They fold to one line when what the card says would be left too
 * little room beside them, and the human can fold or open them. They stay in the page while
 * folded, so their height is known and a number key finds them.
 */
function Choices({ p, c, light }: { p: Panel; c: Card; light: (n: number | undefined) => void }): JSX.Element {
  const name = `choices:${c.id}`;
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ tight: false, small: true });
  const [moved, setMoved] = useState(false);
  const picked = p.folds.get(name);
  const folded = p.armed === undefined && !(picked ?? !room.tight);
  const options = c.options!;
  const media = !!c.attach?.some(isMedia);
  useLayoutEffect(() => {
    const detail = box.current!.closest<HTMLElement>(".pw-detail")!;
    const measure = () => {
      const next = choiceRoom(detail, box.current!, media);
      setRoom((was) => (was.tight === next.tight && was.small === next.small ? was : next));
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(detail);
    return () => seen.disconnect();
  }, [c.id, c.body, options.length, media, p.layout, p.size]);
  useLayoutEffect(() => {
    if (p.armed === undefined) return;
    setMoved(true);
    box.current!.querySelector(`[data-choice="${p.armed}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [p.armed]);
  return (
    <div ref={box} class={`pw-choices${folded ? " is-folded" : ""}${moved ? " is-moved" : ""}`}>
      {folded || picked !== undefined || !room.small ? (
        <button
          class="pw-choices-fold"
          aria-expanded={!folded}
          onClick={() => {
            setMoved(true);
            p.toggleFold(name, folded);
          }}
        >
          <b>{`${options.length} choices`}</b>
          {folded && c.recommend ? <span class="pw-one">{`Recommended: ${c.recommend} ${splitOption(options[c.recommend - 1] ?? "")[0]}`}</span> : null}
          <Icon p={p} name="chevron-down" />
        </button>
      ) : null}
      <div class="pw-choices-clip" inert={folded}>
        <div>
          <div class="pw-options">
            {options.map((_, i) => (
              <Choice key={i} p={p} c={c} n={i + 1} light={light} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Whether open choices leave the rest of the card too little room, and whether they are short anyway. */
function choiceRoom(detail: HTMLElement, box: HTMLElement, media: boolean): { tight: boolean; small: boolean } {
  const list = box.querySelector<HTMLElement>(".pw-options")!;
  const foot = box.closest<HTMLElement>(".pw-foot")!;
  // a sheet over the board is as tall as what is in it, up to the room it opens in
  const over = detail.closest<HTMLElement>(".pw-over");
  const pad = over ? getComputedStyle(over) : undefined;
  const tall = over ? over.clientHeight - parseFloat(pad!.paddingTop) - parseFloat(pad!.paddingBottom) : detail.clientHeight;
  if (!tall) return { tight: false, small: true };
  const open = foot.offsetHeight - box.querySelector<HTMLElement>(".pw-choices-clip")!.offsetHeight + list.offsetHeight;
  const above = [...detail.querySelectorAll<HTMLElement>(".pw-backbar, .pw-head2, .pw-body > .pw-wrap")].reduce((n, e) => n + e.offsetHeight, 0);
  // pictures load later, so a card with some counts as one that needs its room
  return { tight: open > tall * FOOT_SHARE && (media || above + open > tall), small: list.offsetHeight < tall * SMALL_SHARE };
}

const PLACEHOLDER: Record<Card["kind"], string> = { decide: "Write an answer", try: "What did you see?", block: "Add a note", todo: "Add a note" };
const PRIMARY: Partial<Record<Card["kind"], string>> = { try: "Looks good", block: "Done", todo: "Done" };

interface Writing {
  d: Draft;
  written: boolean;
  /** files hover over the page */
  drop: boolean;
  /** the bar, for finding what files may be dropped on */
  bar: { current: HTMLDivElement | null };
  paste: (e: ClipboardEvent) => void;
  input: (text: string) => void;
  /** the files so far, each with a button that takes it off */
  chips: JSX.Element | null;
}

/** What is being written under `key`: a note and files, pasted or dropped anywhere on `zone`. Kept while the human looks elsewhere. */
function useWriting(p: Panel, key: string, zone: string): Writing {
  const [, redraw] = useState(0);
  const [drop, setDrop] = useState(false);
  let draft = p.drafts.get(key);
  if (!draft) p.drafts.set(key, (draft = { note: "", attach: [] }));
  const d: Draft = draft;
  const bump = () => redraw((x) => x + 1);
  const add = (f: string | undefined) => {
    if (f && !d.attach.includes(f)) d.attach.push(f);
    bump();
  };
  const failed = (err: unknown) => p.host.notice(`Could not attach: ${said(err)}`);
  const paste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/"));
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) {
      const ext = (f.type.split("/")[1] || "png").replace("jpeg", "jpg");
      void f
        .arrayBuffer()
        .then((buf) => p.backend.saveAttachment(buf, ext))
        .then(add)
        .catch(failed);
    }
  };
  const dropped = (e: DragEvent) => {
    setDrop(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) {
      const path = p.backend.droppedPath(f);
      // copy at once: a screenshot thumbnail's file is gone soon after the drop
      if (path && p.backend.keepDropped) void p.backend.keepDropped(path).then(add).catch(failed);
      else add(path);
    }
  };
  // files may be dropped anywhere on it, not only on this bar
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = bar.current!.closest<HTMLElement>(zone)!;
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDrop(true);
    };
    const out = (e: DragEvent) => {
      if (!area.contains(e.relatedTarget as Node | null)) setDrop(false);
    };
    area.addEventListener("dragover", over);
    area.addEventListener("dragleave", out);
    area.addEventListener("drop", dropped);
    return () => {
      area.removeEventListener("dragover", over);
      area.removeEventListener("dragleave", out);
      area.removeEventListener("drop", dropped);
    };
  }, [key]);
  const chips = d.attach.length ? (
      <div class="pw-chips">
        {d.attach.map((f) => (
          <span key={f} class="pw-chip" title={f}>
            <Icon p={p} name="paperclip" />
            <span>{basename(f)}</span>
            <button
              aria-label={`Remove ${basename(f)}`}
              onClick={() => {
                d.attach = d.attach.filter((a) => a !== f);
                bump();
              }}
            >
              ×
            </button>
          </span>
        ))}
      </div>
    ) : null;
  return { d, written: !!d.note.trim() || d.attach.length > 0, drop, bar, paste, input: (text) => ((d.note = text), bump()), chips };
}

/** Choices, a note, files dropped or pasted, and the button that sends it all. */
function ReplyBar({ p, c, choices, light }: { p: Panel; c: Card; choices: boolean; light: (n: number | undefined) => void }): JSX.Element {
  const key = `card:${c.id}`;
  const [arming, setArming] = useState(false);
  const { d, written, drop, bar, paste, input, chips } = useWriting(p, key, ".pw-card");
  const busy = p.busy.has(key);
  const primary = PRIMARY[c.kind];
  const armed = p.armed;
  const say = armed ? `Send ${armed}` : written ? "Send" : (primary ?? "Send");
  const send = (from: HTMLElement | null) => {
    const r: Reply = armed ? { choice: armed } : !written && primary ? { comment: primary } : {};
    void p.send(c, r, from);
  };
  return (
    <Foot>
      <div ref={bar} class={`pw-reply${drop ? " is-drop" : ""}${armed || written || primary ? "" : " is-blank"}`}>
        {choices && c.options?.length ? <Choices key={c.id} p={p} c={c} light={light} /> : null}
        {chips}
        <div class="pw-line">
          <textarea
            class="pw-note"
            data-card={c.id}
            rows={1}
            defaultValue={d.note}
            disabled={busy}
            placeholder={c.kind === "decide" && c.options?.length ? "Or write an answer" : PLACEHOLDER[c.kind]}
            title="Paste or drop a picture to attach it. ⌘↩ sends."
            onInput={(e) => input(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.isComposing || !(e.metaKey || e.ctrlKey)) return;
              e.preventDefault();
              send(e.currentTarget);
            }}
            onPaste={paste}
          />
          <button class={`pw-btn pw-send${armed || written || primary ? " is-primary" : ""}`} disabled={busy || !(armed || written || primary)} onClick={(e) => send(e.currentTarget)}>
            {say}
            <kbd aria-label={armed ? "Enter" : "Command Enter"}>
              {armed ? null : <Icon key="command" p={p} name="command" />}
              <Icon key="enter" p={p} name="corner-down-left" />
            </kbd>
          </button>
          <button
            class={`pw-btn pw-dismiss${arming ? " is-sure" : ""}`}
            disabled={busy}
            title={arming ? "Press again to close it without an answer" : "Close it without answering. The agent that asked is told"}
            onClick={(e) => {
              if (!arming) {
                setArming(true);
                setTimeout(() => setArming(false), 3000);
                return;
              }
              void p.act(key, () => p.backend.dismiss(c.id), `Could not dismiss ${c.id}`, "Dismissed", e.currentTarget);
            }}
          >
            {arming ? "Really dismiss?" : "Dismiss"}
          </button>
        </div>
      </div>
    </Foot>
  );
}

/** Going on from what a session said: the words go to it with what they are about. */
function WriteBar({ p, x }: { p: Panel; x: Exchange }): JSX.Element {
  const key = `said:${x.id}`;
  const { d, written, drop, bar, paste, input, chips } = useWriting(p, key, ".pw-detail");
  const busy = p.busy.has(key);
  const can = !!p.backend.exchangeReply && !x.archived;
  const open = canOpenExchange(x) ? (
    <button class={`pw-btn${can ? " is-mark" : " is-primary"}`} aria-label="Open session" title="Open the session" onClick={() => p.goto(x.session)}>
      {can ? <Icon p={p} name="external-link" /> : "Open session"}
    </button>
  ) : null;
  const note = x.archived
    ? "This session is archived."
    : can && !reachable(x, p.snapshot!)
      ? "This session is not listening now. It gets this when you next write to it there."
      : !open && !can
        ? `Runs on ${x.device}, with no Remote Control link to open it from here`
        : undefined;
  return (
    <Foot>
      <div ref={bar} class={`pw-reply${can && drop ? " is-drop" : ""}${written ? "" : " is-blank"}`}>
        {note ? <p class="pw-delivery">{note}</p> : null}
        {can ? chips : null}
        <div class="pw-line">
          {can ? (
            <>
              <textarea
                key={key}
                class="pw-note"
                rows={1}
                defaultValue={d.note}
                disabled={busy}
                placeholder="Write about this"
                title="Paste or drop a picture to attach it. ⌘↩ sends."
                onInput={(e) => input(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.isComposing || !(e.metaKey || e.ctrlKey)) return;
                  e.preventDefault();
                  void p.writeOn(x);
                }}
                onPaste={paste}
              />
              <button class={`pw-btn pw-send${written ? " is-primary" : ""}`} disabled={busy || !written} onClick={() => void p.writeOn(x)}>
                Send
                <kbd aria-label="Command Enter">
                  <Icon p={p} name="command" />
                  <Icon p={p} name="corner-down-left" />
                </kbd>
              </button>
            </>
          ) : null}
          {open}
        </div>
      </div>
    </Foot>
  );
}

/** What no session gets goes to the project's lead: pick one of its sessions. */
function LeadPicker({ p, project, waits }: { p: Panel; project: string; waits: string }): JSX.Element {
  const [busy, setBusy] = useState(false);
  const s = p.snapshot!;
  const list = s.runs
    .filter((r) => r.kind === "session" && projectOf(r, s) === project && !r.done && r.state !== "done" && r.state !== "failed")
    .sort((a, b) => (b.lastActivity ?? "").localeCompare(a.lastActivity ?? ""));
  return (
    <div class="pw-lead">
      <b>{`No session gets ${waits}`}</b>
      <p>{`The session that asked has ended, or none did, and ${project} has no lead. Pick a session to lead it: it is handed what waits now, and whatever is left without a session later.`}</p>
      {list.length ? (
        list.map((r) => (
          <div key={r.id} class="pw-lead-row">
            <span class="pw-one">{p.nameOf(r) || r.id.slice(0, 8)}</span>
            <span class="pw-mid">{STATE[r.state] + (r.device ? ` on ${r.device}` : "")}</span>
            <button
              class="pw-btn"
              disabled={busy}
              onClick={() => {
                if (!p.backend.lead) return p.host.notice(`Pick a lead from the command line: parawatch lead ${project} ${r.id.slice(0, 8)}`);
                setBusy(true);
                void p.backend
                  .lead(project, r.id)
                  .then(
                    () => p.host.notice(`${p.nameOf(r) || r.id.slice(0, 8)} leads ${project} now`),
                    (err) => p.host.notice(`Could not pick a lead: ${said(err)}`),
                  )
                  .finally(() => {
                    setBusy(false);
                    p.host.refresh();
                  });
              }}
            >
              Make lead
            </button>
          </div>
        ))
      ) : (
        <p>
          {`No session is working on ${project} now. In the session that should look after it, run `}
          <code>{`parawatch claim -p ${project} --role lead`}</code>
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ pull requests, issues, notices

const label = (x: { repo: string; number?: number }) => `${x.repo.split("/")[1]}${x.number !== undefined ? `#${x.number}` : ""}`;

/** Opens the page on GitHub. Only the mark: it does nothing to what it opens, so it says no verb. */
function OnGitHub({ p, primary, title = "Open on GitHub", onClick }: { p: Panel; primary?: boolean; title?: string; onClick: (e: JSX.TargetedMouseEvent<HTMLButtonElement>) => void }): JSX.Element {
  return (
    <button class={`pw-btn is-mark${primary ? " is-primary" : ""}`} aria-label="Open on GitHub" title={title} onClick={onClick}>
      <Icon p={p} name="github" />
    </button>
  );
}

function History({ p, items }: { p: Panel; items: NewsItem[] }): JSX.Element | null {
  if (!items.length) return null;
  return (
    <div class="pw-history">
      <h2>Last day</h2>
      {items.map((n, i) => (
        <div key={i} class={`pw-news is-${n.change}`}>
          <i />
          <span class="pw-news-what">{newsWords(n)}</span>
          <Age at={n.at} />
          {n.text ? <Md p={p} text={n.text} cls="pw-md pw-news-text" /> : null}
        </div>
      ))}
    </div>
  );
}

function PrDetail({ p, pr }: { p: Panel; pr: PrView }): JSX.Element {
  const key = `pr:${pr.key}`;
  return (
    <>
      <Head
        crumb={
          <>
            <b>{pr.project ?? pr.repo.split("/")[1]}</b>
            <Out p={p} url={pr.url}>{label(pr)}</Out>
            {pr.session ? <Owner p={p} id={pr.session} name={pr.sessionTitle} /> : pr.author ? <span>{`by ${pr.author}`}</span> : null}
          </>
        }
        title={pr.title}
      >
        <Facts
          rows={[
            [cap(prWait(pr)), "Waits on", pr.stalled ? "is-bad" : pr.yourTurn ? "is-you" : ""],
            [<Age at={pr.since} />, "For"],
            pr.task && [pr.task, "Task"],
            pr.draft && ["Draft", "State"],
          ]}
        />
      </Head>
      <Body>
        {pr.unrouted && !pr.yourTurn && pr.project ? <LeadPicker p={p} project={pr.project} waits="its news" /> : null}
        <History p={p} items={newsOf(p.snapshot!, pr.key)} />
      </Body>
      <Foot>
        <div class="pw-line" data-unseen={pr.yourTurn && !pr.seen ? pr.key : undefined}>
          <OnGitHub p={p} primary onClick={() => p.backend.open(pr.url)} />
          {pr.session ? (
            <button class="pw-btn" onClick={() => p.goto(pr.session!)}>
              Open its session
            </button>
          ) : null}
          {p.backend.ignorePr && (pr.yourTurn || pr.ignored) ? (
            <button
              class="pw-btn pw-push"
              disabled={p.busy.has(key)}
              title={pr.ignored ? "Bring it back to your turn" : "Someone else reviews or merges it. It comes back when someone reviews or comments"}
              onClick={(e) => void p.act(key, () => p.backend.ignorePr!(pr.key, !pr.ignored), "", pr.ignored ? undefined : "Not mine", e.currentTarget)}
            >
              {pr.ignored ? "Bring back" : "Not mine"}
            </button>
          ) : null}
        </div>
      </Foot>
    </>
  );
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** A pull request no longer open, a finished deployment or an issue, from what was told about it. */
function NewsDetail({ p, k }: { p: Panel; k: string }): JSX.Element | null {
  const items = newsOf(p.snapshot!, k);
  const n = items[0];
  if (!n) return null;
  return (
    <>
      <Head
        crumb={
          <>
            <b>{n.project ?? n.repo.split("/")[1]}</b>
            <Out p={p} url={n.url}>{n.label ?? label(n)}</Out>
            {n.session ? <Owner p={p} id={n.session} name={n.sessionTitle} /> : null}
          </>
        }
        title={n.title ?? n.url}
      >
        <div class={`pw-stamp is-${n.change}`}>
          <Icon p={p} name={n.change === "merged" || n.change === "succeeded" ? "check" : "circle-dot"} />
          {cap(newsWords(n))}
        </div>
      </Head>
      <Body>
        <History p={p} items={items} />
      </Body>
      <Foot>
        <div class="pw-line">
          <OnGitHub p={p} onClick={() => p.backend.open(n.url)} />
        </div>
      </Foot>
    </>
  );
}

function IssueDetail({ p, i }: { p: Panel; i: IssueView }): JSX.Element {
  const fresh = i.lastOther && i.lastOther.at > (i.assignedAt ?? "") ? i.lastOther : undefined;
  return (
    <>
      <Head
        crumb={
          <>
            <b>{i.project ?? i.repo.split("/")[1]}</b>
            <Out p={p} url={i.url}>{label(i)}</Out>
          </>
        }
        title={i.title}
      >
        <Facts rows={[i.assignedBy ? [i.assignedBy, "Assigned by"] : undefined, i.assignedAt ? [<Age at={i.assignedAt} />, "Assigned"] : undefined, fresh ? [<>{fresh.by}, <Age at={fresh.at} /></>, "Last comment"] : undefined]} />
      </Head>
      <Body>
        <History p={p} items={newsOf(p.snapshot!, i.key)} />
      </Body>
      <Foot>
        <div class="pw-line">
          <OnGitHub p={p} primary onClick={() => p.backend.open(i.url)} />
          {p.backend.issueAside ? (
            <button
              class="pw-btn pw-push"
              title={i.aside ? "Bring it back to the list" : "Out of the way until someone else comments"}
              onClick={() => void p.act(`issue:${i.key}`, () => p.backend.issueAside!(i.key, !i.aside), "")}
            >
              {i.aside ? "Bring back" : "Set aside"}
            </button>
          ) : null}
        </div>
      </Foot>
    </>
  );
}

function ThreadDetail({ p, t }: { p: Panel; t: InboxThread }): JSX.Element {
  const key = `inbox:${t.key}`;
  const read = (from?: HTMLElement) => void p.act(key, () => p.backend.inboxDone!(t.key), "", "Read", from);
  return (
    <>
      <Head
        crumb={
          <>
            <b>{t.project ?? t.repo.split("/")[1]}</b>
            <Out p={p} url={t.url}>{label(t)}</Out>
          </>
        }
        title={t.title}
      >
        <Facts rows={[[cap(inboxReason(t)), "Why"], [<Age at={t.at} />, "Last news"]]} />
      </Head>
      <Body>{t.item ? <History p={p} items={newsOf(p.snapshot!, t.item)} /> : null}</Body>
      <Foot>
        <div class="pw-line">
          <OnGitHub
            p={p}
            primary
            title={p.backend.inboxDone ? "Open on GitHub and mark it read" : undefined}
            onClick={(e) => {
              p.backend.open(t.url);
              if (p.backend.inboxDone) read(e.currentTarget);
            }}
          />
          {p.backend.inboxDone ? (
            <button class="pw-btn pw-push" title="Here and on GitHub" onClick={(e) => read(e.currentTarget)}>
              Mark read
            </button>
          ) : null}
        </div>
      </Foot>
    </>
  );
}

/** Approve and Reject each take a second press that names what happens, so a stray one deploys nothing. */
function DeployDetail({ p, d }: { p: Panel; d: DeployView }): JSX.Element {
  const where = d.environments.join(", ");
  const asked = p.confirm.get(d.key);
  const sending = p.busy.has(`deploy:${d.key}`);
  const pick = (v: "approved" | "rejected" | undefined) => {
    if (v) p.confirm.set(d.key, v);
    else p.confirm.delete(d.key);
    p.draw();
  };
  return (
    <>
      <Head
        crumb={
          <>
            <b>{d.project ?? d.repo.split("/")[1]}</b>
            <Out p={p} url={d.url}>{d.workflow}</Out>
            {d.startedBy ? <span>{`started by ${d.startedBy}`}</span> : null}
          </>
        }
        title={d.title}
      >
        <Facts rows={[[where, "Deploys to"], [<Age at={d.since} />, "Waiting for"]]} />
        {d.error ? <p class="pw-warn">{`Not done: ${d.error}`}</p> : null}
      </Head>
      <Body>{null}</Body>
      <Foot>
        <div class="pw-line">
          {d.asking || sending ? (
            <span class="pw-mid">{`${(d.asking?.decision ?? asked) === "rejected" ? "Rejecting" : "Approving"}${d.asking ? ` on ${d.asking.to}` : ""}…`}</span>
          ) : !p.backend.deployDecide ? (
            <span class="pw-mid">Approve it on GitHub, or from the Parawatch app</span>
          ) : asked ? (
            <>
              <button key="go" class={`pw-btn is-primary${asked === "rejected" ? " is-stop" : ""}`} onClick={() => void p.decide(d.key, asked)}>
                {asked === "approved" ? `Deploy to ${where}` : "Reject it"}
              </button>
              <button key="no" class="pw-btn" onClick={() => pick(undefined)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button key="yes" class="pw-btn is-primary" onClick={() => pick("approved")}>
                Approve
              </button>
              <button key="reject" class="pw-btn" onClick={() => pick("rejected")}>
                Reject
              </button>
            </>
          )}
        </div>
      </Foot>
    </>
  );
}

// ------------------------------------------------------------------ what was said in chat

/** How much of what the human said stands as the title; more than that is folded under it. */
const SAID_CHARS = 180;

/** What the human said in a session, its answer, and the last report when more came after it. */
function ExchangeDetail({ p, x }: { p: Panel; x: Exchange }): JSX.Element {
  const s = p.snapshot!;
  const r = s.runs.find((y) => y.id === x.session);
  const words = clean(x.said);
  const long = words.length > SAID_CHARS;
  const fold = `said:${x.id}`;
  const open = !!p.folds.get(fold);
  const name = r ? p.nameOf(r) : (x.from ?? x.session.slice(0, 8));
  const before = x.to ? s.exchanges?.find((y) => y.id === x.to) : undefined;
  return (
    <>
      <Head
        crumb={
          <>
            <b>{x.project ?? NONE}</b>
            {canOpenExchange(x) ? <Owner p={p} id={x.session} name={name} /> : <span>{name}</span>}
            {x.device ? <span>{`on ${x.device}`}</span> : null}
            <Age at={x.at} title={`Said ${new Date(x.at).toLocaleString()}`} />
          </>
        }
        title={long ? `${words.slice(0, SAID_CHARS).trimEnd()}…` : words}
      >
        {long ? (
          <button class="pw-said-more" aria-expanded={open} onClick={() => p.toggleFold(fold, !open)}>
            <Icon p={p} name="chevron-right" />
            All you said
          </button>
        ) : null}
        {long && open ? <p class="pw-said">{x.said}</p> : null}
        {before ? (
          <button class="pw-said-more" onClick={() => p.select(`said:${before.id}`)}>
            <Icon p={p} name="corner-down-left" />
            <span class="pw-one">{`About “${clean(before.said)}”`}</span>
          </button>
        ) : null}
      </Head>
      <Body>
        {x.answer ? <Md p={p} text={plainLinks(x.answer)} cls="pw-md" /> : <p class="pw-doing">{noAnswer(x, s)}</p>}
        {x.later ? (
          <div class="pw-later">
            <h2>
              {x.later.n === 1 ? "One report since" : `The last of ${x.later.n} reports since`}
              <Age at={x.later.at} />
            </h2>
            <Md p={p} text={plainLinks(x.later.text)} cls="pw-md" />
          </div>
        ) : null}
      </Body>
      <WriteBar p={p} x={x} />
    </>
  );
}

// ------------------------------------------------------------------ sessions

function RunDetail({ p, r }: { p: Panel; r: Run }): JSX.Element {
  if (p.canChat(r)) {
    p.held = r;
    return <Chat key={r.id} p={p} r={r} />;
  }
  const s = p.snapshot!;
  const kids = under(r, s);
  const cards = s.cards.filter((c) => c.status === "open" && c.session && same(c.session, r.id));
  const prs = (s.prs ?? []).filter((x) => same(x.session, r.id) && !isReview(x));
  const project = projectOf(r, s);
  const lead = r.role === "lead";
  return (
    <>
      <Head
        crumb={
          <>
            <b>{project ?? NONE}</b>
            {r.task ? <span>{r.task}</span> : null}
            <span title={settingsFull(r) ?? undefined}>{settingsLine(r) ?? r.runtime}</span>
            {r.device ? <span>{`on ${r.device}`}</span> : null}
            {lead ? <span class="pw-tag">Lead</span> : null}
          </>
        }
        title={<RunName p={p} r={r} />}
      >
        <Facts
          rows={[
            [r.asks ? (r.asks.via === "permission" ? "Needs you" : "Asked you") : STATE[r.state], "State", r.asks ? "is-you" : r.state === "working" ? "is-go" : r.state === "stalled" || r.state === "failed" ? "is-bad" : ""],
            [<Age at={r.lastActivity} />, "Last activity"],
            r.startedAt ? [<Age at={r.startedAt} />, "Started"] : undefined,
            kids.length ? [kids.length, "Under it"] : undefined,
          ]}
        />
      </Head>
      <Body>
        {r.asks ? (
          <div class="pw-asked">
            <Md p={p} text={r.asks.text} cls="pw-md" />
            <small>{r.asks.via === "permission" ? "A permission prompt holds the session. Allow or deny it there." : "Read from the end of its last message. Answer in the session."}</small>
          </div>
        ) : (
          <p class="pw-doing" title={clean(r.action)}>
            {r.done ? clean(r.done) : clean(r.recap) && r.state !== "working" ? clean(r.recap) : doing(r, s)}
          </p>
        )}
        <Timeline p={p} runs={[r, ...kids]} />
        {cards.length || prs.length ? (
          <div class="pw-links">
            <h2>Waits on</h2>
            {cards.map((c) => (
              <button key={c.id} onClick={() => p.focusCard(c.id)}>
                <span class="pw-dot is-you" />
                <span class="pw-one">{clean(c.title)}</span>
                <Age at={cardStart(c)} />
              </button>
            ))}
            {prs.map((x) => (
              <button key={x.key} onClick={() => p.focusTarget(`pr:${x.key}`)}>
                <span class={`pw-dot ${x.yourTurn ? "is-you" : x.stalled ? "is-bad" : ""}`} />
                <span class="pw-one">{`#${x.number} ${x.title}`}</span>
                <span class="pw-mid">{prWait(x)}</span>
              </button>
            ))}
          </div>
        ) : null}
      </Body>
      <Foot>
        <div class="pw-line">
          {p.canOpen(r) ? (
            <button class="pw-btn is-primary" title={p.openHint(r)} onClick={() => p.goto(r.id)}>
              {r.asks ? "Answer in the session" : "Open session"}
            </button>
          ) : (
            <span class="pw-mid">{r.device ? `Runs on ${r.device}, with no Remote Control link to open it from here` : "This one has no window to open"}</span>
          )}
          <button
            class="pw-btn pw-push"
            title="Out of the lists until it does something new"
            onClick={() => {
              void p.act(`run:${r.id}`, () => p.backend.hideRun(r.id).then(() => p.back()), "");
            }}
          >
            Hide
          </button>
        </div>
      </Foot>
    </>
  );
}

/** A Codex run as a conversation: read it and send it messages. */
function Chat({ p, r }: { p: Panel; r: Run }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pane = new ChatPane(
      r,
      p.backend.chat!,
      { renderMarkdown: (md, e) => p.host.renderMarkdown(md, e), icon: (e, n) => p.host.icon(e, n), notice: (m) => p.host.notice(m), open: (t) => p.backend.open(t) },
      () => p.back(),
      p.chatDrafts,
    );
    ref.current!.appendChild(pane.root);
    pane.start();
    return () => pane.dispose();
  }, [r.id]);
  return <div class="pw-chat-host" ref={ref} />;
}
