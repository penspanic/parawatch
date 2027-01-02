/** The branches a shell command sends to a remote: `git push`, and `gh workflow run --ref`. */
import { remoteRepo } from "../core/repos.js";
import type { PushedBranch } from "../core/types.js";

/** Shell words that may come before the command itself. */
const PREFIX_WORD = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*|env|command|time|noglob|exec|then|do|else|!)$/;
/** A name as it stands: no variable, option or placeholder. */
const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9_./@+-]*$/;
/** `git push` options that take the next word. */
const PUSH_VALUE = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);
const KEPT = 20;

/**
 * The commands of a shell line, each as its words: lists, pipelines and substitutions are taken
 * apart, and what is quoted or in a heredoc is blanked, since it only mentions commands.
 */
export function commandsIn(cmd: string): string[][] {
  const bare = cmd
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, "") // heredoc bodies
    .replace(/'[^']*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
  return bare.split(/&&|\|\||[;|\n&]|\$\(|`|[()]/).flatMap((seg) => {
    const words = seg.trim().split(/\s+/).filter(Boolean);
    while (words.length && PREFIX_WORD.test(words[0]!)) words.shift();
    return words.length ? [words] : [];
  });
}

export function isProgram(word: string | undefined, name: string): boolean {
  return new RegExp(`(^|[\\\\/])${name}(\\.exe)?$`).test(word ?? "");
}

const clean = (ref: string) => ref.replace(/^\+/, "").replace(/^refs\/heads\//, "");

/** What a `git push` names: its branches, or an empty list for the current one. Undefined when it is no push of a branch. */
function pushedBy(words: string[]): string[] | undefined {
  if (!isProgram(words[0], "git")) return undefined;
  let i = 1;
  while (words[i]?.startsWith("-")) i += words[i] === "-C" || words[i] === "-c" ? 2 : 1;
  if (words[i] !== "push") return undefined;
  const args: string[] = [];
  for (i++; i < words.length; i++) {
    const w = words[i]!;
    if (w === "--delete" || w === "-d" || w === "--tags" || w === "--dry-run" || w === "-n") return undefined;
    if (PUSH_VALUE.has(w)) i++;
    else if (!w.startsWith("-") && !/[<>]/.test(w)) args.push(w);
    else if (/^\d*[<>]+$/.test(w)) i++; // a redirection and its file
  }
  const refs = args.slice(1);
  if (refs.length && refs.every((r) => r.startsWith(":"))) return undefined;
  return refs.filter((r) => !r.startsWith(":")).map((r) => clean(r.split(":").pop()!)).filter((r) => r !== "HEAD" && BRANCH.test(r));
}

/** The branch `gh workflow run` starts on. */
function startedOn(words: string[]): string | undefined {
  if (!isProgram(words[0], "gh") || words[1] !== "workflow" || words[2] !== "run") return undefined;
  for (let i = 3; i < words.length; i++) {
    const ref = words[i] === "--ref" || words[i] === "-r" ? words[i + 1] : /^--ref=(.+)$/.exec(words[i]!)?.[1];
    if (ref) return BRANCH.test(clean(ref)) ? clean(ref) : undefined;
  }
  return undefined;
}

/** Whether a command may send a branch: a cheap look before its output is read. */
export function sendsBranch(cmd: string): boolean {
  return /\bpush\b|\bworkflow\s+run\b/.test(cmd) && commandsIn(cmd).some((w) => pushedBy(w) || startedOn(w));
}

/** The branches `cmd` sent, from its words and from what it printed. */
export function branchesSent(cmd: string, output = "", at?: string): PushedBranch[] {
  const names: string[] = [];
  let pushed = false;
  for (const words of commandsIn(cmd)) {
    const push = pushedBy(words);
    pushed ||= !!push;
    const ref = startedOn(words);
    names.push(...(push ?? []), ...(ref ? [ref] : []));
  }
  let repo: string | undefined;
  const out = new Map<string, PushedBranch>();
  if (pushed)
    for (const line of output.split(/\r?\n/)) {
      const to = /^\s*(?:remote: )?To (\S+)$/.exec(line);
      if (to) repo = remoteRepo(to[1]!);
      // " * [new branch]  HEAD -> fix-login", "   1a2b3c..4d5e6f  fix-login -> fix-login"
      const ref = /^\s*[*+]?\s*(?:\[new branch\]|[0-9a-f]{7,}\.{2,3}[0-9a-f]{7,})\s+\S+ -> (\S+)/.exec(line);
      if (ref) out.set(ref[1]!, { branch: ref[1]!, repo, at });
    }
  for (const branch of names) if (!out.has(branch)) out.set(branch, { branch, repo, at });
  return [...out.values()];
}

/** Adds to a list of pushed branches, the latest last and each once. */
export function addPushed(list: PushedBranch[], more: PushedBranch[], keep = KEPT): PushedBranch[] {
  const out = list.slice();
  for (const p of more) {
    const i = out.findIndex((x) => x.branch === p.branch && (!x.repo || !p.repo || x.repo === p.repo));
    const had = i >= 0 ? out.splice(i, 1)[0] : undefined;
    out.push({ ...p, repo: p.repo ?? had?.repo });
  }
  return out.slice(-keep);
}
