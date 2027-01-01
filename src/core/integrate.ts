import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { endedSessions, furthest, gaveReplies, inboxFrom, leadOf, readInbox, readState, sameSession, sessionConsumer, type InboxItem } from "./ops.js";
import { advance, homeDir, readCursor, readEvents, withLock, writeCursor } from "./store.js";
import { inboxLines, itemProject } from "./format.js";
import { langOf, words } from "./lang.js";
import type { Card, PwEvent } from "./types.js";
import { insidePath } from "./paths.js";
import { leftInChat } from "../adapters/leftInChat.js";
import { readTailLines } from "../adapters/jsonl.js";
import type { State } from "./state.js";

export const BEGIN = "<!-- parawatch:begin -->";
export const END = "<!-- parawatch:end -->";

/**
 * Words every block written from now on carries. A block with them points to the installed version
 * for how to use parawatch, so it stays right across releases and is never reported as older.
 */
const POINTS_TO_GUIDE = "not from this file";

/**
 * The block for a project's instruction file. It holds only what belongs to the project and does
 * not change with a release: the project's name, that the human answers on cards, and where the
 * commands are explained. The commands themselves come from the installed version (the skill,
 * `parawatch guide`, `--help`), so a release never leaves this block behind.
 */
export function instructions(project?: string): string {
  const p = project ?? "<project>";
  return `${BEGIN}
## Parawatch

This repository is the parawatch project \`${p}\`. The human follows this work through \`parawatch\` and answers there, not in chat.

- Before your first parawatch command in a session, run \`parawatch guide\` or follow the \`parawatch\` skill. Both match the installed version: take commands and flags from there, ${POINTS_TO_GUIDE}.
- Claims and cards take \`--project ${p}\`.
- Anything you need from the human goes on a card, never only in your reply. Never answer a card yourself.
${END}`;
}

/** Insert or replace the parawatch block in an instruction file. Returns true when the file changed. */
export function writeInstructions(file: string, project?: string): boolean {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const block = instructions(project);
  let next: string;
  const a = text.indexOf(BEGIN);
  const b = text.indexOf(END);
  if (a >= 0 && b > a) next = text.slice(0, a) + block + text.slice(b + END.length);
  else next = text + (text && !text.endsWith("\n") ? "\n" : "") + (text ? "\n" : "") + block + "\n";
  if (next === text) return false;
  fs.writeFileSync(file, next);
  return true;
}

/** Take the parawatch block out of an instruction file. Returns true when the file changed. */
export function removeInstructions(file: string): boolean {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  const a = text.indexOf(BEGIN);
  const b = text.indexOf(END);
  if (a < 0 || b < a) return false;
  const before = text.slice(0, a).replace(/\n+$/, "");
  const after = text.slice(b + END.length).replace(/^\n+/, "");
  const next = before && after ? `${before}\n\n${after}` : before ? `${before}\n` : after;
  fs.writeFileSync(file, next);
  return true;
}

/** The parawatch block in a file, and the project it names, if any. */
function readBlock(file: string): { block: string; project?: string } | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const a = text.indexOf(BEGIN);
  const b = text.indexOf(END);
  if (a < 0 || b < a) return undefined;
  const block = text.slice(a, b + END.length);
  const project = /--project (\S+)/.exec(block)?.[1];
  return { block, project: project === "<project>" ? undefined : project };
}

/**
 * Whether a file has the parawatch block, and whether it is an older one that still spells out
 * commands (written before 0.3.32) and so falls behind each release.
 */
export function instructionState(file: string): "current" | "outdated" | "absent" {
  const found = readBlock(file);
  if (!found) return "absent";
  return found.block.includes(POINTS_TO_GUIDE) ? "current" : "outdated";
}

/** The `init` command that rewrites a file's block for this version, keeping the project it names. */
export function initCommand(file: string): string {
  const project = readBlock(file)?.project;
  return `parawatch init -f ${path.basename(file)}${project ? ` -p ${project}` : ""}`;
}

/**
 * Claude Code hook: given the hook's JSON on stdin, return text to add to the turn with what the
 * session has not been told yet. What it returns is delivered: in a session it moves the session's
 * cursor past it, so neither the session's own `wait` nor the Stop hook gives it again. Without a
 * session it only peeks at the project.
 */
export function hookContext(input: { session_id?: string; cwd?: string }, project?: string): string | undefined {
  const events = readEvents();
  const state = readState(events);
  const session = input.session_id;
  let name = project;
  if (!name && session) name = state.claims.find((c) => sameSession(session, c.session))?.project;
  if (!name && input.cwd) {
    for (const p of state.projects.values()) if (p.paths.some((x) => insidePath(input.cwd!, x))) name = p.name;
  }
  if (!name && !session) return undefined;
  if (!session) {
    const items = inboxFrom(events, readCursor(name!), { project: name }, state);
    return items.length ? newsText(items, "pending", state, name) : undefined;
  }
  // A session reads its own news with its own cursor; one that used to wait on its project moved the
  // project's cursor instead, so whichever is further says what it has handled.
  const consumer = sessionConsumer(session);
  const read = (evs: PwEvent[], st: State) => {
    const pos = furthest(readCursor(consumer), name ? readCursor(name) : {});
    return { pos, items: inboxFrom(evs, pos, { session, project: name }, st) };
  };
  if (!read(events, state).items.length) return undefined;
  const items = withLock(() => {
    const evs = readEvents();
    const { pos, items } = read(evs, readState(evs));
    if (items.length) {
      gaveReplies(items);
      writeCursor(consumer, advance(pos, items));
    }
    return items;
  });
  return items.length ? newsText(items, "pending", readState(), name) : undefined;
}

/**
 * The text a hook gives the session for its news: a headline, the lines `wait` prints, what to do.
 * "afterTurn" is news that came after the turn ended (the Stop hook), "pending" news not handled
 * yet (the prompt hook). Written in the language of `project`, or of the first item's project.
 */
export function newsText(items: InboxItem[], when: "afterTurn" | "pending", state: Pick<State, "langs">, project?: string): string {
  const w = words(langOf(state, project ?? (items[0] && itemProject(items[0]))));
  const replies = items.filter((i) => i.kind === "reply").length;
  const cards = items.filter((i) => i.card).length;
  const counts = w.counts(cards, items.length - cards - replies, replies);
  const head = when === "afterTurn" ? w.afterTurn(counts) : w.pending(counts, project);
  return [head, ...inboxLines(items, state), cards ? w.actClose : items.length > replies ? w.act : ""].filter(Boolean).join("\n");
}

/** How long the human has to answer in chat before the session is asked to use a card. */
export const CHAT_GRACE_MS = 5 * 60_000;
const LOG_TAIL_BYTES = 4 * 1024 * 1024;

/**
 * For the Stop hook: a check, called now and then after the turn, of whether the session left a
 * question or pictures for the human only in chat. It gives the text to wake the session with,
 * "later" while it is too soon to say, or nothing when there is nothing (more) to ask. Only for a
 * session of a registered project. A human who is there answers in chat within minutes, so it waits
 * that long, and a new turn ends it: that turn's own hook looks at what is still open.
 */
export function chatCheck(input: { session_id?: string; cwd?: string; transcript_path?: string }, now: () => number = Date.now): () => string | "later" | undefined {
  const log = input.transcript_path;
  const read = (toLead: boolean) => {
    try {
      return log ? leftInChat(readTailLines(log, LOG_TAIL_BYTES), toLead) : undefined;
    } catch {
      return undefined; // no log to read
    }
  };
  const turn = read(false)?.turn;
  const started = now();
  return () => {
    if (!turn) return undefined;
    const state = readState();
    const claim = state.claims.find((c) => sameSession(c.session, input.session_id));
    let project = claim && state.projects.has(claim.project) ? claim.project : undefined;
    if (!claim && input.cwd) for (const p of state.projects.values()) if (p.paths.some((x) => insidePath(input.cwd!, x))) project = p.name;
    if (!project) return undefined;
    const lead = leadOf(state, endedSessions(state))(project);
    const toLead = !!lead && !sameSession(lead, input.session_id) && claim?.role !== "lead";
    const left = read(toLead);
    if (!left || left.turn !== turn) return undefined;
    // the last answer may reach the log a moment after the hook starts
    if (!left.questions.length && !left.files.length) return now() - started < 5_000 ? "later" : undefined;
    if (now() - (left.endedAt ? Date.parse(left.endedAt) : started) < CHAT_GRACE_MS) return "later";
    const w = words(langOf(state, project));
    return `${w.leftHead}\n${w.left(left.questions, left.files, toLead)}`;
  };
}

/** Best-effort desktop notification. Never throws, never blocks. */
/** The desktop app writes its pid here while it runs, so the CLI leaves notifications to it. */
export function desktopPidPath(): string {
  return path.join(homeDir(), "desktop.pid");
}

function desktopAppRunning(): boolean {
  try {
    const pid = Number(fs.readFileSync(desktopPidPath(), "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** `news`: what is new on a card an agent put back in front of the human. */
export function notify(card: Card, news?: string): void {
  if (process.env.PARAWATCH_NOTIFY === "0") return;
  if (card.kind === "todo") return; // a to-do waits in the panel
  if (desktopAppRunning()) return; // the app notifies, with its own badge
  const title = `parawatch · ${card.project}`;
  const body = `${card.kind === "decide" ? "Decide" : card.kind === "try" ? "Try" : "Blocked"}${news ? ", again" : ""}: ${card.title}${news ? `. ${news}` : ""}`;
  try {
    if (process.platform === "darwin") {
      const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      spawn("osascript", ["-e", `display notification "${esc(body)}" with title "${esc(title)}"`], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    } else if (process.platform === "linux") {
      spawn("notify-send", [title, body], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    }
  } catch {
    // no notifier available
  }
}

export { readInbox };
