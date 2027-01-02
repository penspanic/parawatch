/**
 * What the human said to each session, and what the session answered. Both are marked in the logs:
 * Claude Code writes who a message came from, so a background job's notice or another session's
 * message is never taken for the human's, and it writes which message ended a turn.
 *
 * A day of logs can be gigabytes, nearly all of it tool output, so only lines with one of a few
 * marks are parsed, a file is read back a limited way once, and after that only where it grew.
 */
import fs from "node:fs";
import path from "node:path";
import { blocks, claudeProjectsDir, fromHuman, isInterrupt, scanWork } from "./claudeCode.js";
import { codexSessionsDir, dayDirs, promptBlock } from "./codex.js";
import { isObj, readHeadLines, str } from "./jsonl.js";
import { addPushed } from "./pushes.js";
import { LANGS, words } from "../core/lang.js";
import type { Exchange, ExchangeReply, PushedBranch } from "../core/types.js";

/** An exchange as its log has it, before anything is known about its session. */
export interface Talk extends Exchange {
  cwd?: string;
  /** folders of the files its session edited, the last one last: they tell the project it works for */
  touched?: string[];
  /** when the first report after the answer came */
  laterFrom?: string;
  /** the human wrote in the session again after the answer, so they have read it */
  followed?: boolean;
}

const SAID_CHARS = 4000;
const ANSWER_CHARS = 20_000;
const PUSHED_KEPT = 100;
/** How far back a log is read the first time. */
const FIRST_LOOK_BYTES = 64 * 1024 * 1024;
/** Small, so the app the reading runs in stays quick to answer meanwhile. */
const CHUNK_BYTES = 1024 * 1024;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** What the human wrote, without what the runtime put around it; undefined when nothing is theirs. */
export function ownWords(text: string, pictures = false): string | undefined {
  const t = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<\/?pasted_content\b[^>]*>/g, "")
    .trim();
  // a command they ran in the session's own shell, or its output
  if (/^<(bash-(input|stdout|stderr)|command-(name|message|args)|local-command-\w+)>/.test(t)) return undefined;
  return t || (pictures ? "(a picture)" : undefined);
}

/** The exchanges of one session, built up from its records in order. */
export class Conversation {
  readonly talks: Talk[] = [];
  touched: string[] = [];
  /** branches the session pushed or started a workflow on, the latest last */
  pushed: PushedBranch[] = [];
  /** the message that ended the last turn: a long one is logged in several records */
  private lastEnd?: string;
  /** words written in parawatch that were put in, or that the session got before what is read of its log */
  private told = new Set<string>();
  private begun = false;

  constructor(
    readonly session: string,
    readonly runtime: string,
    public cwd?: string,
  ) {}

  /**
   * Put in what the human wrote to the session from parawatch and it got by `at`: the log has it
   * only as what a tool or a hook printed.
   */
  hear(replies: ExchangeReply[], at: string, whole = true): void {
    const first = !this.begun;
    this.begun = true;
    for (const r of replies) {
      if (!r.given || r.given > at || this.told.has(r.id)) continue;
      this.told.add(r.id);
      if (!first || whole) this.say(r.text || "(a picture)", r.at, { id: r.id, to: r.about.id });
    }
  }

  say(text: string, at: string, from?: { id: string; to: string }): void {
    const cur = this.talks.at(-1);
    // said while the turn ran, or again after stopping it: one answer covers it all
    if (cur && cur.answer === undefined) {
      cur.said = clip(`${cur.said}\n\n${text}`, SAID_CHARS);
      cur.stopped = undefined;
      return;
    }
    if (cur) cur.followed = true;
    this.talks.push({ id: from?.id ?? `${this.session}@${at}`, to: from?.to, session: this.session, runtime: this.runtime, at, said: clip(text, SAID_CHARS), cwd: this.cwd });
  }

  end(text: string, at: string, message?: string): void {
    const cur = this.talks.at(-1);
    if (!cur) return;
    const more = !!message && message === this.lastEnd;
    this.lastEnd = message;
    if (cur.answer === undefined || (more && !cur.later)) {
      cur.answer = clip(more && cur.answer ? `${cur.answer}\n\n${text}` : text, ANSWER_CHARS);
      cur.answeredAt = at;
      cur.stopped = undefined;
    } else {
      cur.laterFrom ??= at;
      cur.later = { n: (cur.later?.n ?? 0) + (more ? 0 : 1), at, text: clip(more ? `${cur.later!.text}\n\n${text}` : text, ANSWER_CHARS) };
    }
  }

  stop(): void {
    const cur = this.talks.at(-1);
    if (cur && cur.answer === undefined) cur.stopped = true;
  }

  edited(dirs: string[]): void {
    if (dirs.length) this.touched = [...this.touched.filter((d) => !dirs.includes(d)), ...dirs].slice(-50);
  }

  forget(before: string): void {
    while (this.talks.length && (this.talks[0]!.later?.at ?? this.talks[0]!.answeredAt ?? this.talks[0]!.at) < before) this.talks.shift();
  }
}

type Block = { type?: string; text?: string };
const textOf = (bs: Block[]) => bs.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n").trim();

/** Put one record of a Claude Code log into its conversation. */
export function feedClaude(c: Conversation, rec: unknown): void {
  if (!isObj(rec) || rec.isSidechain === true || rec.isCompactSummary === true) return;
  const at = str(rec.timestamp);
  if (!at) return;
  if (str(rec.cwd)) c.cwd = str(rec.cwd);
  if (rec.type === "assistant") {
    const m = isObj(rec.message) ? rec.message : {};
    const work = scanWork([rec]);
    c.edited(work.touched);
    if (work.pushed.length) c.pushed = addPushed(c.pushed, work.pushed, PUSHED_KEPT);
    if (m.stop_reason !== "end_turn" || str(m.model)?.startsWith("<")) return;
    const text = textOf(blocks(rec));
    if (text) c.end(text, at, str(m.id));
    return;
  }
  if (isInterrupt(rec)) return c.stop();
  let said: Block[] | undefined;
  const att = rec.attachment;
  if (fromHuman(rec)) said = blocks(rec);
  // written while the turn ran, and handed to it then
  else if (rec.type === "attachment" && isObj(att) && isObj(att.origin) && att.origin.kind === "human") said = typeof att.prompt === "string" ? [{ type: "text", text: att.prompt }] : Array.isArray(att.prompt) ? att.prompt.filter(isObj) : [];
  if (!said) return;
  const words = ownWords(textOf(said), said.some((b) => b.type === "image"));
  if (words) c.say(words, at);
}

const PASSED_ON = LANGS.map((l) => words(l).codexWake);

/** Put one record of a Codex log into its conversation. */
export function feedCodex(c: Conversation, rec: unknown): void {
  if (!isObj(rec) || !isObj(rec.payload)) return;
  const at = str(rec.timestamp);
  const p = rec.payload;
  if (!at) return;
  if (rec.type === "response_item" && p.type === "message" && p.role === "user") {
    const words = promptBlock(p);
    // news the Parawatch app queued to the thread is not the human's own message
    if (words && !PASSED_ON.some((x) => words.startsWith(x))) c.say(words, at);
  } else if (rec.type === "event_msg" && p.type === "task_complete") {
    const text = str(p.last_agent_message)?.trim();
    if (text) c.end(text, at, str(p.turn_id));
  } else if (rec.type === "event_msg" && p.type === "turn_aborted") c.stop();
}

const CLAUDE_MARKS = ['"kind":"human"', '"stop_reason":"end_turn"', "[Request interrupted by user", '"name":"Edit"', '"name":"Write"', '"name":"Bash"'].map((m) => Buffer.from(m));
const CODEX_MARKS = ['"role":"user"', '"type":"task_complete"', '"type":"turn_aborted"'].map((m) => Buffer.from(m));

/** A line longer than this is tool output or a picture; what kind of record it is stands at its ends. */
const LONG_LINE = 16 * 1024;
const ENDS = 4 * 1024;

/** The lines of a piece of a log that hold one of these marks, in order. */
export function* markedLines(buf: Buffer, marks: Buffer[]): Generator<string> {
  const has = (from: number, to: number) => {
    const part = buf.subarray(from, to);
    return marks.some((m) => part.includes(m));
  };
  for (let from = 0; from < buf.length; ) {
    const nl = buf.indexOf(10, from);
    const to = nl < 0 ? buf.length : nl;
    if (to - from > LONG_LINE ? has(from, from + ENDS) || has(to - ENDS, to) : has(from, to)) yield buf.toString("utf8", from, to);
    from = to + 1;
  }
}

function bySession(replies: Iterable<ExchangeReply>): Map<string, ExchangeReply[]> {
  const out = new Map<string, ExchangeReply[]>();
  for (const r of [...replies].sort((a, b) => (a.given ?? "").localeCompare(b.given ?? ""))) out.set(r.session, [...(out.get(r.session) ?? []), r]);
  return out;
}

interface Followed {
  /** undefined for a log that has nothing the human said: a job an agent started */
  talk?: Conversation;
  offset: number;
  /** when the log was begun */
  born: number;
  marks: Buffer[];
  feed: (c: Conversation, rec: unknown) => void;
}

/** Follows the logs of a machine. For a process that stays: the first look is long, the next ones are short. */
export class ExchangeLog {
  private files = new Map<string, Followed>();
  private reading?: Promise<void>;

  constructor(private keepMs: number) {}

  /** Read what the logs got since the last time. Another call while one runs waits for that one. */
  read(now = Date.now(), replies: Iterable<ExchangeReply> = []): Promise<void> {
    this.reading ??= this.readAll(now, bySession(replies)).finally(() => (this.reading = undefined));
    return this.reading;
  }

  /** Every exchange of the time kept, the last one said first. */
  talks(): Talk[] {
    const seen = new Set<string>();
    // a session forked from another starts with a copy of its log: what is in both was said in the older one
    return [...this.files.values()]
      .sort((a, b) => a.born - b.born)
      .flatMap((f) => f.talk?.talks.map((t) => ({ ...t, touched: f.talk!.touched })) ?? [])
      .sort((a, b) => b.at.localeCompare(a.at))
      .filter((t) => {
        const same = `${t.at} ${t.said}`;
        return !seen.has(same) && !!seen.add(same);
      });
  }

  /** The branches each session pushed, as far back as its log was read. */
  pushes(): (PushedBranch & { session: string })[] {
    return [...this.files.values()].flatMap((f) => f.talk?.pushed.map((p) => ({ ...p, session: f.talk!.session })) ?? []);
  }

  private async readAll(now: number, replies: Map<string, ExchangeReply[]>): Promise<void> {
    const since = now - this.keepMs;
    const live = new Set<string>();
    for (const [file, runtime] of logFiles(since, now)) {
      live.add(file);
      try {
        await this.follow(file, runtime, replies);
      } catch {
        // gone or held by another program; the next look tries again
      }
    }
    const before = new Date(since).toISOString();
    for (const [file, f] of this.files) {
      if (live.has(file)) f.talk?.forget(before);
      else this.files.delete(file);
    }
  }

  private async follow(file: string, runtime: string, replies: Map<string, ExchangeReply[]>): Promise<void> {
    const { size, birthtimeMs } = await fs.promises.stat(file);
    let f = this.files.get(file);
    // the first piece of a log read from its middle starts in the middle of a line
    let torn = false;
    if (!f || size < f.offset) {
      f = runtime === "codex" ? codexFile(file) : { talk: new Conversation(path.basename(file, ".jsonl"), runtime), offset: 0, born: 0, marks: CLAUDE_MARKS, feed: feedClaude };
      f.offset = Math.max(0, size - FIRST_LOOK_BYTES);
      f.born = birthtimeMs;
      torn = f.offset > 0;
      this.files.set(file, f);
    }
    if (!f.talk) return;
    const own = replies.get(f.talk.session) ?? [];
    const whole = !torn;
    if (size > f.offset) await this.readOn(file, f, size, torn, (rec) => {
      const at = isObj(rec) ? str(rec.timestamp) : undefined;
      if (at) f.talk!.hear(own, at, whole);
    });
    // what it got and has not answered yet
    f.talk.hear(own, new Date().toISOString(), whole);
  }

  private async readOn(file: string, f: Followed, size: number, torn: boolean, before: (rec: unknown) => void): Promise<void> {
    const fd = await fs.promises.open(file, "r");
    try {
      let rest: Buffer = Buffer.alloc(0);
      let pos = f.offset;
      while (pos < size) {
        const buf = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - pos));
        const { bytesRead } = await fd.read(buf, 0, buf.length, pos);
        if (!bytesRead) break;
        pos += bytesRead;
        let part = Buffer.concat([rest, buf.subarray(0, bytesRead)]);
        if (torn) {
          const nl = part.indexOf(10);
          part = nl < 0 ? Buffer.alloc(0) : part.subarray(nl + 1);
          torn = nl < 0;
        }
        // a line still being written is read the next time
        const end = part.lastIndexOf(10) + 1;
        for (const line of markedLines(part.subarray(0, end), f.marks)) {
          try {
            const rec: unknown = JSON.parse(line);
            before(rec);
            f.feed(f.talk!, rec);
          } catch {
            // not a record
          }
        }
        rest = part.subarray(end);
        f.offset = pos - rest.length;
      }
    } finally {
      await fd.close();
    }
  }
}

/** A Codex log. A job an agent started with `codex exec`, or a helper of another thread, has no words of the human. */
function codexFile(file: string): Followed {
  const first = readHeadLines(file, 128 * 1024)[0];
  const meta = isObj(first) && first.type === "session_meta" && isObj(first.payload) ? first.payload : undefined;
  const id = str(meta?.id) ?? str(meta?.session_id);
  const own = id && str(meta?.originator) !== "codex_exec" && typeof meta?.source === "string" && meta.source !== "exec";
  return { talk: own ? new Conversation(id, "codex", str(meta?.cwd)) : undefined, offset: 0, born: 0, marks: CODEX_MARKS, feed: feedCodex };
}

/** The session logs written to since a moment, with their runtime. */
function* logFiles(sinceMs: number, now: number): Generator<[file: string, runtime: string]> {
  const list = (dir: string) => {
    try {
      return fs.readdirSync(dir).map((f) => path.join(dir, f));
    } catch {
      return [];
    }
  };
  const fresh = (f: string) => {
    try {
      return f.endsWith(".jsonl") && fs.statSync(f).mtimeMs >= sinceMs;
    } catch {
      return false;
    }
  };
  for (const d of list(claudeProjectsDir())) for (const f of list(d)) if (fresh(f)) yield [f, "claude-code"];
  for (const d of dayDirs(codexSessionsDir(), sinceMs, now)) for (const f of list(d)) if (path.basename(f).startsWith("rollout-") && fresh(f)) yield [f, "codex"];
}
