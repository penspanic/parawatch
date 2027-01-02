import { attachLines } from "./media.js";
import { settingsLine } from "./model.js";
import { machineJobs, machineStale } from "./machines.js";
import type { InboxItem } from "./ops.js";
import { langOf, words, type Lang, type Words } from "./lang.js";
import { cardStart } from "./needs.js";
import type { State } from "./state.js";
import type { SyncStatus } from "./sync.js";
import type { Card, DeployView, ExchangeReply, InboxThread, IssueView, Machine, NewsItem, PrView, Run } from "./types.js";
import { inboxReason, newsWords } from "./words.js";

export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return "?";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

// ------------------------------------------------------------------ terminal

export interface View {
  color: boolean;
  /** terminal columns; every line stays within this */
  width: number;
  /** show runtime and ids */
  wide: boolean;
  /** show finished subagents one by one instead of as a count */
  all: boolean;
}

export function view(opts: { wide?: boolean; all?: boolean } = {}): View {
  const out = process.stdout;
  const color = process.env.NO_COLOR ? false : process.env.FORCE_COLOR ? true : Boolean(out.isTTY);
  const width = out.columns || Number(process.env.COLUMNS) || 120;
  return { color, width: Math.max(50, width), wide: Boolean(opts.wide), all: Boolean(opts.all) };
}

const PLAIN: View = { color: false, width: 120, wide: false, all: false };

const SGR = { bold: "1", dim: "2", red: "31", green: "32", yellow: "33", blue: "34", magenta: "35", cyan: "36" } as const;
type Paint = keyof typeof SGR;

function paint(v: View, s: string, ...codes: Paint[]): string {
  if (!v.color || !s || !codes.length) return s;
  return `\x1b[${codes.map((c) => SGR[c]).join(";")}m${s}\x1b[0m`;
}

function charWidth(cp: number): number {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  )
    return 2;
  return 1;
}

/** Columns a string takes in a terminal (CJK and emoji count as two). */
export function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += charWidth(ch.codePointAt(0)!);
  return w;
}

/** Cut to at most `max` columns, ending with … when cut. */
export function fit(s: string, max: number): string {
  if (max <= 0) return "";
  if (textWidth(s) <= max) return s;
  let w = 0;
  let out = "";
  for (const ch of s) {
    const c = charWidth(ch.codePointAt(0)!);
    if (w + c > max - 1) break;
    out += ch;
    w += c;
  }
  return out + "…";
}

function pad(s: string, n: number): string {
  return s + " ".repeat(Math.max(0, n - textWidth(s)));
}

/** One line of plain text from an agent message: no markdown, no line breaks. */
export function clean(s: string): string {
  return s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|`/g, "")
    .replace(/^\s*(?:[-*>]|#+)\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

// ------------------------------------------------------------------ cards

const KIND_LABEL: Record<Card["kind"], string> = { decide: "decide", try: "try", block: "blocked", todo: "to do" };
const KIND_PAINT: Record<Card["kind"], Paint> = { decide: "yellow", try: "cyan", block: "red", todo: "blue" };

/** Cards as aligned rows: id, kind, project, title, age. */
export function cardRows(cards: Card[], v: View = PLAIN, now = Date.now(), indent = "", extra: Record<string, string> = {}): string[] {
  const idW = Math.max(3, ...cards.map((c) => c.id.length));
  const projW = Math.min(16, Math.max(0, ...cards.map((c) => textWidth(c.project + (c.task ? `/${c.task}` : "")))));
  const noteOf = (c: Card) => (c.rounds ? ` · round ${c.rounds.length + 1}` : "") + (c.status === "answered" ? " · answered" : c.status === "closed" ? " · closed" : "") + (extra[c.id] ? ` · ${extra[c.id]}` : "");
  const fixed = textWidth(indent) + idW + 2 + 7 + 2 + projW + 2 + 2 + 4;
  const titleW = Math.min(v.width - fixed, Math.max(0, ...cards.map((c) => textWidth(c.title + noteOf(c)))));
  return cards.map((c) => {
    const proj = c.project + (c.task ? `/${c.task}` : "");
    const age = ago(cardStart(c), now).padStart(4);
    const note = noteOf(c);
    const title = fit(c.title, titleW - textWidth(note));
    const dim = c.status !== "open";
    return [
      indent,
      paint(v, pad(c.id, idW), "bold"),
      "  ",
      paint(v, pad(KIND_LABEL[c.kind], 7), dim ? "dim" : KIND_PAINT[c.kind]),
      "  ",
      pad(fit(proj, projW), projW),
      "  ",
      paint(v, pad(title + note, titleW), ...(dim ? (["dim"] as Paint[]) : [])),
      "  ",
      paint(v, age, "dim"),
    ].join("");
  });
}

export function cardLine(c: Card, now = Date.now()): string {
  return cardRows([c], PLAIN, now)[0]!.trimEnd();
}

/** Local clock time, as in "14:05". */
function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** What was said on one round of a card, in order. */
function said(r: Pick<Card, "options" | "answers" | "comments">): string[] {
  const lines = [
    ...r.answers.map((a) => {
      const choice = a.choice !== undefined ? ` chose ${a.choice}${r.options?.[a.choice - 1] ? ` (${r.options[a.choice - 1]})` : ""}` : "";
      const late = a.late ? "  (not used: given at the same time as the answer before it, which stands)" : "";
      return { at: a.at, text: ["", `${a.by}${a.dev ? ` on ${a.dev}` : ""}${choice}${a.comment ? `: ${a.comment}` : ""}${late}`, ...(a.attach ?? []).map((f) => `  attached ${f}`)] };
    }),
    ...r.comments.map((m) => ({ at: m.at, text: [`${m.by}: ${m.text}`] })),
  ];
  return lines.sort((a, b) => a.at.localeCompare(b.at)).flatMap((l) => l.text);
}

export function cardDetail(c: Card): string {
  const out: string[] = [];
  out.push(`${c.id} · ${KIND_LABEL[c.kind]} · ${c.project}${c.task ? ` [${c.task}]` : ""} · ${c.status}`);
  out.push(c.title);
  if (c.body) out.push("", c.body);
  if (c.options?.length) {
    out.push("");
    c.options.forEach((o, i) => out.push(`  ${i + 1}. ${o}${c.recommend === i + 1 ? "  (recommended)" : ""}`));
  }
  const changed = c.changedAt ? ` (changed ${hhmm(c.changedAt)})` : "";
  if (c.action) out.push("", `Runs on yes${changed}: ${c.action}`);
  if (c.preview) out.push("", `Preview${c.action ? "" : changed}${c.previewFile ? ` of ${c.previewFile}` : ""}:`, ...c.preview.split("\n").map((l) => `  ${l}`));
  if (c.look) out.push("", `Look at: ${c.look}`);
  for (const o of c.open ?? []) out.push(`Open: ${o}`);
  for (const a of attachLines(c.attach, c.media)) out.push(`Attached: ${a}`);
  if (c.media?.grid) out.push(`Laid out in ${c.media.grid} columns`);
  if (c.from || c.session) out.push(`From: ${[c.from, c.session ? `session ${c.session.slice(0, 8)}` : ""].filter(Boolean).join(", ")}`);
  out.push(`Opened: ${new Date(c.openedAt).toLocaleString()}${c.since ? `, first came up ${new Date(c.since).toLocaleDateString()}` : ""}`);
  if (c.dev) out.push(`Machine: ${c.dev}`);
  for (const [i, r] of (c.rounds ?? []).entries()) {
    out.push("", `Round ${i + 1}, ${new Date(r.at).toLocaleString()}${r.title !== c.title ? `: ${r.title}` : ""}`);
    if (r.attach !== c.attach) for (const a of attachLines(r.attach, r.media)) out.push(`Attached: ${a}`);
    out.push(...said(r));
  }
  if (c.rounds) out.push("", `Round ${c.rounds.length + 1}, ${new Date(c.againAt!).toLocaleString()}`);
  out.push(...said(c));
  if (c.closeNote) out.push("", `Closed: ${c.closeNote}`);
  return out.join("\n");
}

/** A pull request change in words, with who made it when that was a person. */
export function prChangeText(change: string, by?: string, lang: Lang = "en"): string {
  const w = words(lang);
  const text = w.pr[change] ?? change;
  return by && by !== "github" && by !== "external" ? w.by(text, by) : text;
}

/** One line of what reached an agent, as `wait` and `inbox` print it, in the project's language. */
export function inboxLine(i: InboxItem, lang: Lang = "en"): string {
  const w = words(lang);
  if (i.kind === "handed" && i.pr) {
    const p = i.pr;
    return `[${p.project ?? "?"}] PR ${p.ref.repo}#${p.ref.number}${p.title ? ` "${p.title}"` : ""} ${w.handedPr} (${p.ref.url})`;
  }
  if (i.kind === "reply" && i.reply) return replyText(i.reply, w);
  if (i.kind === "pr" && i.pr) {
    const p = i.pr;
    return `[${p.project ?? "?"}] PR ${p.ref.repo}#${p.ref.number}${p.title ? ` "${p.title}"` : ""}: ${p.change ? prChangeText(p.change, i.by, lang) : w.news}${p.text ? `; ${p.text}` : ""} (${p.ref.url})`;
  }
  const card = i.card!;
  const head = `[${card.project}] ${card.id} "${card.title}"`;
  const answer = () => {
    const parts: string[] = [];
    if (i.choice !== undefined) parts.push(w.chose(i.choice, i.choiceText));
    if (i.comment) parts.push(`${w.said}: ${i.comment}`);
    if (i.attach?.length) parts.push(`${w.attached}: ${i.attach.join(", ")}`);
    if (i.earlier) parts.push(w.earlier(i.earlier));
    return parts;
  };
  if (i.kind === "handed") {
    const was = answer();
    return `${head} ${w.handedCard}; ${was.length ? `${w.theAnswer}: ${was.join("; ")}` : w.notAnswered}`;
  }
  if (i.kind === "comment") return `${head} ${w.comment}: ${i.comment}`;
  if (i.kind === "dismissed") return `${head} ${w.dismissed}${i.comment ? `; ${w.said}: ${i.comment}` : ""}`;
  // words where a choice was asked for: the human is not done with this card
  const more = i.choice === undefined && !i.earlier && card.options?.length && card.status === "answered" && !card.answers.some((a) => a.choice !== undefined) ? ` (${w.again(card.id)})` : "";
  return `${head} ${answer().join("; ")}${more}`;
}

const quote = (s: string) => s.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n");

/** What the human wrote about something the session said, with what it is about. */
function replyText(r: ExchangeReply, w: Words): string {
  const at = (iso: string) => {
    const d = new Date(iso);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
  };
  const a = r.about;
  return [
    `${r.project ? `[${r.project}] ` : ""}${w.wrote}`,
    r.text,
    ...(r.attach?.length ? [`${w.attached}: ${r.attach.join(", ")}`] : []),
    "",
    w.about,
    `${w.theySaid(at(a.at))}\n${quote(a.said)}`,
    ...(a.answer ? [`${w.youSaid(at(a.answeredAt ?? a.at))}\n${quote(a.answer)}`] : []),
    ...(a.later ? [`${w.youReported(a.later.n, at(a.later.at))}\n${quote(a.later.text)}`] : []),
    w.replyAct,
  ].join("\n");
}

/** The project an item belongs to, for its language. */
export function itemProject(i: InboxItem): string | undefined {
  return i.pr?.project ?? i.card?.project ?? i.reply?.project;
}

/** Lines for items, each in its project's language. */
export function inboxLines(items: InboxItem[], state: Pick<State, "langs">): string[] {
  return items.map((i) => inboxLine(i, langOf(state, itemProject(i))));
}

const STATE_MARK: Record<Run["state"], string> = {
  working: "●",
  waiting: "◐",
  idle: "○",
  done: "✓",
  stalled: "!",
  failed: "✗",
  unknown: "?",
};

const STATE_PAINT: Record<Run["state"], Paint[]> = {
  working: ["green"],
  waiting: ["yellow"],
  idle: ["dim"],
  done: ["dim"],
  stalled: ["red"],
  failed: ["red"],
  unknown: ["dim"],
};

const ENDED = new Set<Run["state"]>(["done", "idle"]);

// ------------------------------------------------------------------ pull requests

function prLabel(p: PrView): string {
  return `${p.repo.split("/")[1]}#${p.number}`;
}

/** Open pull requests: what each waits on, for how long, and the session that owns it. */
export function prRows(prs: PrView[], v: View = PLAIN, now = Date.now(), indent = ""): string[] {
  const idW = Math.max(4, ...prs.map((p) => textWidth(prLabel(p))));
  const waitW = Math.min(30, Math.max(6, ...prs.map((p) => textWidth(waitText(p)))));
  const ownW = Math.min(24, Math.max(0, ...prs.map((p) => textWidth(ownerText(p)))));
  const fixed = textWidth(indent) + idW + 2 + waitW + 2 + 4 + 2 + (ownW ? ownW + 2 : 0);
  const titleW = Math.max(8, v.width - fixed);
  return prs.map((p) => {
    const age = ago(p.since, now).padStart(4);
    return [
      indent,
      paint(v, pad(prLabel(p), idW), "bold"),
      "  ",
      paint(v, pad(fit(waitText(p), waitW), waitW), ...(p.stalled ? (["red"] as Paint[]) : ["yellow"] as Paint[])),
      "  ",
      paint(v, age, ...(p.stalled ? (["red"] as Paint[]) : ["dim"] as Paint[])),
      "  ",
      ownW ? paint(v, pad(fit(ownerText(p), ownW), ownW), "dim") + "  " : "",
      fit(p.title, titleW),
    ].join("").trimEnd();
  });
}

/** Deployments waiting for the human: where to, what, who started it and how long it waits. */
export function deployRows(deploys: DeployView[], v: View = PLAIN, now = Date.now(), indent = ""): string[] {
  const label = (d: DeployView) => `${d.repo.split("/")[1]} ${d.environments.join(", ")}`;
  const note = (d: DeployView) =>
    d.error ? `failed: ${d.error}` : d.asking ? `${d.asking.decision === "approved" ? "approving" : "rejecting"} on ${d.asking.to}` : [d.workflow, d.startedBy ? `by ${d.startedBy}` : ""].filter(Boolean).join(" ");
  const idW = Math.max(4, ...deploys.map((d) => textWidth(label(d))));
  const noteW = Math.min(36, Math.max(0, ...deploys.map((d) => textWidth(note(d)))));
  const fixed = textWidth(indent) + idW + 2 + 4 + 2 + (noteW ? noteW + 2 : 0);
  const titleW = Math.max(8, v.width - fixed);
  return deploys.map((d) =>
    [
      indent,
      paint(v, pad(label(d), idW), "bold"),
      "  ",
      paint(v, ago(d.since, now).padStart(4), "dim"),
      "  ",
      noteW ? paint(v, pad(fit(note(d), noteW), noteW), ...(d.error ? (["red"] as Paint[]) : (["dim"] as Paint[]))) + "  " : "",
      fit(d.title, titleW),
    ]
      .join("")
      .trimEnd(),
  );
}

/** Issues assigned to the human: who assigned each and when, and the latest word from someone else. */
export function issueRows(issues: IssueView[], v: View = PLAIN, now = Date.now(), indent = ""): string[] {
  const label = (i: IssueView) => `${i.repo.split("/")[1]}#${i.number}`;
  const note = (i: IssueView) =>
    [i.assignedBy ? `from ${i.assignedBy}` : "", i.lastOther && i.lastOther.at > (i.assignedAt ?? "") ? `${i.lastOther.by} wrote ${ago(i.lastOther.at, now)} ago` : "", i.aside ? "set aside" : ""]
      .filter(Boolean)
      .join(", ");
  const idW = Math.max(4, ...issues.map((i) => textWidth(label(i))));
  const noteW = Math.min(36, Math.max(0, ...issues.map((i) => textWidth(note(i)))));
  const fixed = textWidth(indent) + idW + 2 + 4 + 2 + (noteW ? noteW + 2 : 0);
  const titleW = Math.max(8, v.width - fixed);
  return issues.map((i) =>
    [
      indent,
      paint(v, pad(label(i), idW), ...(i.aside ? (["dim"] as Paint[]) : (["bold"] as Paint[]))),
      "  ",
      paint(v, ago(i.assignedAt ?? i.lastOther?.at, now).padStart(4), "dim"),
      "  ",
      noteW ? paint(v, pad(fit(note(i), noteW), noteW), "dim") + "  " : "",
      fit(i.title, titleW),
    ]
      .join("")
      .trimEnd(),
  );
}

/** GitHub notifications from other people: where, why, when, and the key to mark one read. */
export function inboxRows(threads: InboxThread[], v: View = PLAIN, now = Date.now(), indent = ""): string[] {
  const label = (t: InboxThread) => (t.number !== undefined ? `${t.repo.split("/")[1]}#${t.number}` : t.repo);
  const idW = Math.max(4, ...threads.map((t) => textWidth(label(t))));
  const whyW = Math.min(32, Math.max(0, ...threads.map((t) => textWidth(inboxReason(t)))));
  const keyW = Math.max(0, ...threads.map((t) => textWidth(t.key)));
  const fixed = textWidth(indent) + idW + 2 + 4 + 2 + whyW + 2 + keyW + 2;
  const titleW = Math.max(8, v.width - fixed);
  return threads.map((t) =>
    [
      indent,
      paint(v, pad(label(t), idW), "bold"),
      "  ",
      paint(v, ago(t.at, now).padStart(4), "dim"),
      "  ",
      paint(v, pad(fit(inboxReason(t), whyW), whyW), "yellow"),
      "  ",
      paint(v, pad(t.key, keyW), "dim"),
      "  ",
      fit(t.title, titleW),
    ]
      .join("")
      .trimEnd(),
  );
}

/** Recent changes on pull requests and issues, newest first. */
export function newsRows(news: NewsItem[], v: View = PLAIN, now = Date.now(), indent = ""): string[] {
  const label = (n: NewsItem) => n.label ?? `${n.repo.split("/")[1]}#${n.number}`;
  const idW = Math.max(4, ...news.map((n) => textWidth(label(n))));
  const whatW = Math.min(30, Math.max(0, ...news.map((n) => textWidth(newsWords(n)))));
  const fixed = textWidth(indent) + 4 + 2 + idW + 2 + whatW + 2;
  const restW = Math.max(8, v.width - fixed);
  return news.map((n) => {
    const tone: Paint[] = /^(ci_failed|conflict|changes_requested|queue_removed|rejected|failed)$/.test(n.change) ? ["red"] : /^(merged|approved|ci_passed|succeeded)$/.test(n.change) ? ["green"] : [];
    const owner = n.sessionTitle ?? n.project;
    return [
      indent,
      paint(v, ago(n.at, now).padStart(4), "dim"),
      "  ",
      paint(v, pad(label(n), idW), "bold"),
      "  ",
      tone.length ? paint(v, pad(fit(newsWords(n), whatW), whatW), ...tone) : pad(fit(newsWords(n), whatW), whatW),
      "  ",
      fit(n.title ?? "", Math.max(8, restW - (owner ? Math.min(24, textWidth(owner)) + 2 : 0))) + (owner ? paint(v, `  ${fit(owner, 24)}`, "dim") : ""),
    ]
      .join("")
      .trimEnd();
  });
}

export function waitText(p: PrView): string {
  if (p.yourTurn) return `waiting for your ${p.yourTurn}`;
  if (p.ignored) return `${p.waitingOn}, ignored`;
  if (p.reviewRequested && !p.mine) return `${p.stalled ? "long " : ""}waiting for your review`;
  const who = p.who?.length && p.waitingOn === "review" ? ` (${p.who.join(", ")})` : "";
  if (p.stalled && p.waitingOn === "merge held") return "merge held, stuck";
  return `${p.stalled ? "stuck in " : ""}${p.waitingOn}${who}`;
}

function ownerText(p: PrView): string {
  return p.sessionTitle ?? (p.project ? p.project + (p.task ? `/${p.task}` : "") : "");
}

/** Sessions that asked the human something in chat instead of on a card. */
export function askRows(runs: Run[], v: View = PLAIN, now = Date.now(), indent = ""): string[] {
  const asking = runs.filter((r) => r.asks);
  const nameW = Math.min(32, Math.max(8, ...asking.map((r) => textWidth(r.title))));
  return asking.map((r) => {
    const age = ago(r.asks!.at ?? r.lastActivity, now).padStart(4);
    const room = Math.max(8, v.width - textWidth(indent) - nameW - 2 - 4 - 2 - 10);
    const where = r.project ? `${r.project}` : "other";
    return [
      indent,
      paint(v, pad(fit(r.title, nameW), nameW), "bold"),
      "  ",
      paint(v, age, "dim"),
      "  ",
      paint(v, fit(clean(r.asks!.text), room), ...(r.asks!.blocked ? (["red"] as Paint[]) : ["yellow"] as Paint[])),
      "  ",
      paint(v, `(${where})`, "dim"),
    ].join("");
  });
}
/** Finished subagents older than this fold into one "N finished" line. */
const FOLD_AFTER_MS = 5 * 60_000;
export const OTHER = "other";

function whatText(r: Run): string {
  if (r.error) return `unreadable: ${r.error}`;
  if (r.done) return `done · ${clean(r.done)}`;
  if (r.asks) return `${r.asks.blocked ? "blocked" : "asks"}: ${clean(r.asks.text)}`;
  const a = clean((r.state === "idle" && r.recap) || r.action || "");
  if (r.state === "stalled") return a ? `stalled · ${a}` : "stalled";
  return a;
}

const SOURCE_NOTE: Partial<Record<NonNullable<Run["projectSource"]>, string>> = { edits: "~edits", prompt: "~prompt" };

interface Row {
  prefix: string;
  run?: Run;
  folded?: { count: number; newest?: string };
}

/** Runs grouped by project, children drawn as a tree under their parent, one terminal line each. */
export function runsTree(runs: Run[], v: View = PLAIN, now = Date.now(), indent = ""): string {
  const groups = new Map<string, Run[]>();
  for (const r of runs) {
    const k = r.project ?? OTHER;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const names = [...groups.keys()].sort((a, b) => (a === OTHER ? 1 : b === OTHER ? -1 : a.localeCompare(b)));

  // rows first, so every group shares one set of columns
  const blocks: { name: string; rows: Row[] }[] = [];
  for (const name of names) {
    const rs = groups.get(name)!;
    const ids = new Set(rs.map((r) => r.id));
    const rows: Row[] = [];
    const walk = (r: Run, prefix: string, cont: string) => {
      rows.push({ prefix, run: r });
      const kids = rs.filter((x) => x.parent === r.id);
      const shown = v.all ? kids : kids.filter((k) => !(ENDED.has(k.state) && now - Date.parse(k.lastActivity ?? "") > FOLD_AFTER_MS));
      const folded = kids.filter((k) => !shown.includes(k));
      const items: (Run | Row["folded"])[] = [...shown];
      if (folded.length) items.push({ count: folded.length, newest: folded.map((k) => k.lastActivity ?? "").sort().pop() });
      items.forEach((it, i) => {
        const last = i === items.length - 1;
        const p = cont + (last ? "└ " : "├ ");
        const c = cont + (last ? "  " : "│ ");
        if (it && "id" in it) walk(it, p, c);
        else rows.push({ prefix: p, folded: it });
      });
    };
    for (const r of rs.filter((r) => !r.parent || !ids.has(r.parent))) walk(r, indent + "  ", indent + "  ");
    blocks.push({ name, rows });
  }

  const all = blocks.flatMap((b) => b.rows);
  const nameW = Math.min(
    Math.max(24, Math.floor(v.width * 0.4)),
    Math.max(12, ...all.map((row) => textWidth(row.prefix) + 2 + textWidth(row.run?.title ?? ""))),
  );
  const wideW = v.wide ? 24 : 0;
  // the machine a run is on gets a column of its own, so a long title cannot cut it off
  const devW = Math.min(12, Math.max(0, ...all.map((row) => (row.run?.device ? textWidth(row.run.device) : 0))));
  const devCol = devW ? devW + 2 : 0;

  const out: string[] = [];
  for (const { name, rows } of blocks) {
    if (name === OTHER) out.push(indent + paint(v, "other", "bold") + paint(v, "  not in a registered project", "dim"));
    else out.push(indent + paint(v, name, "bold"));
    for (const row of rows) {
      const lead = paint(v, row.prefix, "dim");
      const room = nameW - textWidth(row.prefix) - 2;
      if (row.folded) {
        const label = `✓ ${row.folded.count} finished`;
        out.push(lead + paint(v, pad(fit(label, room + 2), room + 2), "dim") + "  " + paint(v, ago(row.folded.newest, now).padStart(4), "dim"));
        continue;
      }
      const r = row.run!;
      const ended = ENDED.has(r.state);
      const titlePaint: Paint[] = r.role === "lead" ? ["bold"] : ended ? ["dim"] : [];
      const mark = paint(v, STATE_MARK[r.state], ...STATE_PAINT[r.state]);
      // the repeat count and the PR count stay whole; a long title gives way before them
      const tail = (r.repeats ? ` ×${r.repeats + 1}` : "") + (r.prs?.length ? ` (${r.prs.length} PR)` : "");
      const keep = textWidth(tail);
      const label = keep && room - keep >= 6 ? fit(r.title, room - keep) + tail : r.title + tail;
      const title = paint(v, pad(fit(label, room), room), ...titlePaint);
      const age = paint(v, ago(r.lastActivity, now).padStart(4), "dim");
      const dev = devW ? "  " + paint(v, pad(fit(r.device ?? "", devW), devW), "cyan") : "";
      const src = (r.projectSource && SOURCE_NOTE[r.projectSource]) || "";
      const wide = v.wide ? "  " + paint(v, pad(fit(`${r.runtime} ${r.id.slice(0, 8)}${settingsLine(r) ? " " + settingsLine(r) : ""}${src ? " " + src : ""}`, wideW - 2), wideW - 2), "dim") : "";
      const restW = v.width - nameW - 2 - 4 - devCol - wideW - 2;
      const whatPaint: Paint[] = r.error || r.state === "stalled" || r.state === "failed" || r.asks?.blocked ? ["red"] : r.asks ? ["yellow"] : ended ? ["dim"] : [];
      const what = restW >= 8 ? "  " + paint(v, fit(whatText(r), restW), ...whatPaint) : "";
      out.push(`${lead}${mark} ${title}  ${age}${dev}${wide}${what}`.trimEnd());
    }
  }
  return out.join("\n");
}

// ------------------------------------------------------------------ sharing

/** `parawatch sync status` as text. */
export function syncText(st: SyncStatus | undefined, color = false, now = Date.now()): string {
  const v: View = { ...PLAIN, color };
  if (!st) return "This machine keeps its log to itself. To share it with another machine: parawatch sync setup <folder> --device <name>";
  const lines = [
    `${paint(v, st.device, "bold")} writes to ${st.dir}`,
    `adapter  ${st.adapter}${st.ok ? "" : paint(v, " (out of step)", "yellow")}${st.lastSync ? ` · last in step ${ago(st.lastSync, now)} ago` : ""}${st.pending ? ` · ${st.pending} file(s) on the way` : ""}`,
  ];
  if (!st.peers.length) lines.push("peers    none yet");
  for (const p of st.peers) {
    const state = p.connected === true ? paint(v, "connected", "green") : p.connected === false ? paint(v, "not connected", "yellow") : "seen";
    lines.push(`peer     ${p.name}  ${state}${p.lastSeen && p.connected !== true ? ` · last ${ago(p.lastSeen, now)} ago` : ""}${p.address ? ` · ${p.address}` : ""}${p.version ? ` · parawatch ${p.version}` : ""}`);
  }
  if (st.conflicts.length) lines.push(paint(v, `conflicts ${st.conflicts.length}:`, "yellow"), ...st.conflicts.map((c) => `  ${c}`));
  if (st.error) lines.push(paint(v, st.error, "yellow"));
  return lines.join("\n");
}

// ---------------------------------------------------------------- machines

const GB = 1024 ** 3;
const gb = (n: number) => (n >= 1000 * GB ? `${(n / (1024 * GB)).toFixed(1)} TB` : `${Math.round(n / GB)} GB`);

/** Every machine with its load, and the jobs its reports named. */
export function machinesText(machines: Machine[], color = false, now = Date.now()): string {
  const v: View = { ...PLAIN, color };
  if (!machines.length) return "No machine has been read yet.";
  return machines
    .map((m) => {
      const stale = machineStale(m, now);
      const lines = [`${paint(v, m.name, "bold")}  ${[m.version, m.by && `read by ${m.by}`, stale && (m.at ? `last read ${ago(m.at, now)} ago` : "never read")].filter(Boolean).join(" · ")}`];
      if (m.error) lines.push(`  ${paint(v, m.error, "red")}`);
      const load = [
        m.cpu && `CPU ${m.cpu.percent}%`,
        m.memory && `memory ${gb(m.memory.used)} of ${gb(m.memory.total)}`,
        ...(m.gpus ?? []).map((g) => `${g.name}${g.percent === undefined ? "" : ` ${g.percent}%`}${g.memory ? `, ${gb(g.memory.used)} of ${gb(g.memory.total)}` : ""}`),
        ...(m.disks ?? []).map((d) => `${d.name} ${gb(d.free)} free`),
      ].filter(Boolean);
      if (load.length) lines.push(`  ${load.join(" · ")}`);
      for (const r of m.reports ?? []) {
        if (r.error) lines.push(`  ${r.name}: ${paint(v, r.error, "red")}`);
        if (r.state === "paused" || r.note) lines.push(`  ${r.name}: ${[r.state === "paused" && "paused", r.note].filter(Boolean).join(", ")}`);
      }
      const { working, waiting, ended } = machineJobs(m);
      for (const j of [...working, ...waiting, ...ended.slice(0, 5)]) {
        const tone = j.state === "working" ? "green" : j.state === "failed" ? "red" : "dim";
        const at = j.endedAt ?? j.startedAt ?? j.queuedAt;
        lines.push(`  ${paint(v, j.state.padEnd(8), tone)} ${[j.title, j.progress !== undefined && j.state === "working" && `${Math.round(j.progress * 100)}%`, j.session?.name ?? j.who, j.with, at && ago(at, now), j.why, j.note].filter(Boolean).join(" · ")}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}
