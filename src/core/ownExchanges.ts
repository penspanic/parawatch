/** This machine's exchanges: whose session each was in, which ones the human read, and the file the other machines see. */
import fs from "node:fs";
import path from "node:path";
import type { Talk } from "../adapters/exchanges.js";
import { archivedSessions, lastFocused, withRemote } from "./desktop.js";
import { toShare, type SharedExchanges } from "./exchanges.js";
import { attribute } from "./runs.js";
import type { State } from "./state.js";
import { deviceName, sharedDir } from "./store.js";
import type { Exchange, Run } from "./types.js";

/**
 * Answers the human saw in the Claude app, where they were the last thing in their session: the
 * human opened it after the answer came, or it is the one on screen there now and they are at the
 * computer (`present`). An answer that reports were already piled on may have been missed.
 */
export function seenInApp(talks: Talk[], present: boolean, focused: ReadonlyMap<string, number> = lastFocused()): string[] {
  const latest = Math.max(0, ...focused.values());
  return talks
    .filter((t) => {
      const at = focused.get(t.session);
      if (!at || !t.answeredAt || t.followed) return false;
      if (at >= Date.parse(t.answeredAt)) return !t.laterFrom || at < Date.parse(t.laterFrom);
      return present && at === latest && !t.laterFrom;
    })
    .map((t) => t.id);
}

/** Give each exchange its session's name, project and link. `runs` has the sessions seen lately. */
export function ownExchanges(talks: Talk[], state: State, runs: Run[]): Exchange[] {
  const known = new Map(runs.filter((r) => !r.device).map((r) => [r.id, r]));
  const older = new Map<string, Run>();
  for (const t of talks) if (!known.has(t.session) && !older.has(t.session)) older.set(t.session, { id: t.session, runtime: t.runtime, kind: "session", title: "", state: "unknown", cwd: t.cwd, touched: t.touched });
  for (const r of withRemote(attribute([...older.values()], state))) known.set(r.id, r);
  const archived = archivedSessions();
  return talks.map(({ cwd: _c, touched: _t, laterFrom: _l, followed, ...x }) => {
    const r = known.get(x.session)!;
    return { ...x, read: followed || state.readExchanges.has(x.id) || undefined, project: r.project, from: r.name || r.work || r.title || x.session.slice(0, 8), remote: r.remote, archived: archived(x.session) || undefined };
  });
}

// ---------------------------------------------------------------- other machines

const SHARE_EVERY_MS = 30_000;
const FILE = /^([a-z0-9][a-z0-9-]{0,31})\.json$/;
let last: { file: string; text: string; at: number } | undefined;

function dirOf(): string | undefined {
  const s = sharedDir();
  return s ? path.join(s, "exchanges") : undefined;
}

/** Write this machine's exchanges where the others read them: when they changed, at most every half minute. */
export function shareExchanges(own: Exchange[], now = Date.now()): void {
  const dir = dirOf();
  if (!dir) return;
  const device = deviceName();
  const file = path.join(dir, `${device}.json`);
  const exchanges = toShare(own);
  const text = JSON.stringify(exchanges);
  if (last?.file === file && (last.text === text || now - last.at < SHARE_EVERY_MS)) return;
  const body: SharedExchanges = { v: 1, device, at: new Date(now).toISOString(), exchanges };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${device}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(body) + "\n");
    fs.renameSync(tmp, file);
    last = { file, text, at: now };
  } catch {
    // the folder may be busy syncing; the next look writes it again
  }
}

const cache = new Map<string, { mtimeMs: number; got: SharedExchanges }>();

/** What the other machines wrote. */
export function othersExchanges(): SharedExchanges[] {
  const dir = dirOf();
  if (!dir) return [];
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: SharedExchanges[] = [];
  for (const n of names.sort()) {
    const device = FILE.exec(n)?.[1];
    if (!device || device === deviceName()) continue;
    const file = path.join(dir, n);
    try {
      const { mtimeMs } = fs.statSync(file);
      let hit = cache.get(file);
      if (hit?.mtimeMs !== mtimeMs) cache.set(file, (hit = { mtimeMs, got: { ...(JSON.parse(fs.readFileSync(file, "utf8")) as SharedExchanges), device } }));
      out.push(hit!.got);
    } catch {
      // half synced; read it next time
    }
  }
  return out;
}
