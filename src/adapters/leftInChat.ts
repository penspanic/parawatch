/**
 * What a Claude Code session left for the human only in chat: a question its turn ended with, or
 * pictures and videos it sent them, with no card. Read from the session's log.
 */
import path from "node:path";
import { IMAGE_FILE, VIDEO_FILE } from "../core/media.js";
import { LANGS, words } from "../core/lang.js";
import { WRAP_UP, blocks, fromHuman, isInterrupt, promptText, trailingQuestion } from "./claudeCode.js";
import { isObj, oneLine, str } from "./jsonl.js";

export interface LeftInChat {
  /** when the last turn began; changes when a new one does */
  turn?: string;
  /** when the last answer was written */
  endedAt?: string;
  questions: string[];
  /** file names of pictures and videos */
  files: string[];
}

/** A parawatch command that puts something in front of the human, at a command's start. */
const CARD_COMMAND = /(?:^|[\n;&|(]|\bnpx)\s*(?:parawatch|node\s+\S*cli\.js)\s+(?:ask|try|block|todo|again|edit|comment)\b/;
const SEND_FILE = /(^|__)SendUserFile$/;
const SEND_MESSAGE = /(^|__)(SendMessage|send_message)$/;

/**
 * Looks at everything since the human last wrote, over several turns: a question stays open when a
 * background job starts the next turn. A turn that used a card counts as having put it all there.
 * `toLead`: the session reports to a lead, so what it sent in a message is on its way to a card.
 * A turn the hook itself started by asking about this is skipped, so it asks once.
 */
export function leftInChat(recs: unknown[], toLead = false): LeftInChat {
  const out: LeftInChat = { questions: [], files: [] };
  let questions: string[] = [];
  let files: string[] = [];
  let ask: string | undefined;
  let text = "";
  let handled = false;
  // a human's message answered without any work is a conversation, not a report
  let talk = false;
  const endTurn = () => {
    const q = ask ?? trailingQuestion(text);
    if (handled) out.questions = out.files = [];
    else if (!talk) {
      if (q) questions.push(oneLine(q.replace(/\*\*/g, ""), 200));
      out.questions = [...new Set([...out.questions, ...questions])];
      out.files = [...new Set([...out.files, ...files])];
    }
    questions = [];
    files = [];
    ask = undefined;
    text = "";
    handled = false;
    talk = false;
  };
  for (const r of recs) {
    if (!isObj(r) || r.isSidechain === true || r.isCompactSummary === true) continue;
    const ts = str(r.timestamp);
    if (r.type === "attachment" && isObj(r.attachment) && isObj(r.attachment.origin) && r.attachment.origin.kind === "human") {
      // written while the turn ran: the human has seen what came before
      out.questions = [];
      out.files = [];
      files = [];
    } else if (r.type === "user") {
      const human = fromHuman(r) || isInterrupt(r) || (!isObj(r.origin) && !!promptText(r));
      if (!human && !(isObj(r.origin) && str(r.origin.kind))) continue;
      if (blocks(r).some((b) => b.type === "tool_result")) continue;
      endTurn();
      out.turn = ts;
      if (human) {
        out.questions = [];
        out.files = [];
        talk = true;
      } else if (askedBefore(blocks(r).map((b) => b.text ?? "").join("\n"))) {
        out.questions = [];
        out.files = [];
        handled = true;
      }
    } else if (r.type === "assistant" && r.isMeta !== true) {
      for (const b of blocks(r)) {
        if (b.type === "text" && b.text?.trim()) {
          text = b.text;
          out.endedAt = ts;
        }
        if (b.type !== "tool_use") continue;
        const name = String(b.name ?? "");
        const input = b.input ?? {};
        if (WRAP_UP.test(name)) {
          ask = str(input.ask);
          continue;
        }
        talk = false;
        if (name === "AskUserQuestion" || (name === "Bash" && CARD_COMMAND.test(str(input.command) ?? "")) || (toLead && SEND_MESSAGE.test(name))) handled = true;
        if (SEND_FILE.test(name) && Array.isArray(input.files)) {
          for (const f of input.files) if (typeof f === "string" && (IMAGE_FILE.test(f) || VIDEO_FILE.test(f))) files.push(path.basename(f));
        }
      }
    }
  }
  endTurn();
  return out;
}

function askedBefore(text: string): boolean {
  return LANGS.some((l) => text.includes(words(l).leftHead));
}
