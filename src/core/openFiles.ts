/** Which files a running process has open. A background job holds its output file until it ends, so this tells one that is quiet from one that is gone. */

import { execFileSync } from "node:child_process";
import fs from "node:fs";

/** how long an answer is good for: asking looks through every process on the machine */
const GOOD_FOR_MS = 60_000;
const known = new Map<string, { at: number; open: boolean }>();

/** The ones of `files` that a process has open now. None where that cannot be told: on Windows, or without `lsof`. */
export function heldOpen(files: string[], platform: NodeJS.Platform = process.platform): Set<string> {
  if (platform === "win32") return new Set();
  const now = Date.now();
  for (const [f, k] of known) if (now - k.at >= GOOD_FOR_MS) known.delete(f);
  const inodes = new Map<string, number>();
  for (const f of new Set(files)) {
    if (known.has(f)) continue;
    try {
      inodes.set(f, fs.statSync(f).ino);
    } catch {
      // gone, or never on this machine
    }
  }
  if (inodes.size) {
    const open = openInodes([...inodes.keys()]);
    for (const [f, ino] of inodes) known.set(f, { at: now, open: open.has(ino) });
  }
  return new Set(files.filter((f) => known.get(f)?.open));
}

function openInodes(files: string[]): Set<number> {
  let out = "";
  try {
    out = execFileSync("lsof", ["-Fi", "--", ...files], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] });
  } catch (err) {
    // lsof exits 1 when one of the files is open nowhere, and still names the others
    out = String((err as { stdout?: unknown }).stdout ?? "");
  }
  return new Set(out.split("\n").filter((l) => l[0] === "i").map((l) => Number(l.slice(1))));
}
