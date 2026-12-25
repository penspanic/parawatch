import fs from "node:fs";
import path from "node:path";
import type { State } from "./state.js";

// The repositories behind projects, so `#12` on a card can link to the right issue or pull request.

/** `host/owner/repo` of a git remote URL (https, ssh or scp-like), lower case. */
export function remoteRepo(url: string): string | undefined {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?([^/:\s]+)[:/](?:\d+\/)?([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : undefined;
}

/** The git folder a checkout shares with its worktrees; undefined when `dir` is not the top of a checkout. */
function commonGitDir(dir: string): string | undefined {
  try {
    const git = path.join(dir, ".git");
    if (!fs.statSync(git).isFile()) return git;
    const to = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(git, "utf8"))?.[1]?.trim();
    if (!to) return undefined;
    const own = path.resolve(dir, to);
    const common = path.join(own, "commondir");
    return fs.existsSync(common) ? path.resolve(own, fs.readFileSync(common, "utf8").trim()) : own;
  } catch {
    return undefined;
  }
}

/** The `origin` remote of a checkout, read from its git config (a worktree points at the main one's). */
export function originOf(dir: string): string | undefined {
  const git = commonGitDir(dir);
  if (!git) return undefined;
  try {
    const config = fs.readFileSync(path.join(git, "config"), "utf8");
    const url = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/.exec(config)?.[1];
    return url ? remoteRepo(url) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every checkout of the repository whose top is `dir`: the main one and its worktrees, as
 * `git worktree list` has them. Read from git's own files: this runs for every project at each
 * refresh, and starting git twice for each held the app up for a third of a second. A folder
 * inside a bigger repository (a notes vault, a monorepo package) has no `.git` of its own and gets
 * nothing, so it does not claim the whole repository.
 */
export function checkoutsOf(dir: string): string[] {
  const git = commonGitDir(dir);
  if (!git) return [];
  const out = path.basename(git) === ".git" ? [path.dirname(git)] : [];
  const trees = path.join(git, "worktrees");
  let names: string[] = [];
  try {
    names = fs.readdirSync(trees);
  } catch {
    // no worktrees
  }
  for (const n of names) {
    try {
      // the path of the worktree's `.git` file, from this folder when it is relative
      const link = fs.readFileSync(path.join(trees, n, "gitdir"), "utf8").trim();
      if (link) out.push(path.dirname(path.resolve(trees, n, link)));
    } catch {
      // being added or removed
    }
  }
  return out;
}

/**
 * The repository a project's bare `#12` refers to, as `host/owner/repo` in lower case: the origin
 * of the first of its folders that is a git checkout on this machine, else the one repository all
 * its linked pull requests come from. A notes folder inside another repository is not a checkout
 * of its own, so it does not count.
 */
export function projectRepo(state: State, project: string): string | undefined {
  for (const dir of state.projects.get(project)?.paths ?? []) {
    const repo = originOf(dir);
    if (repo) return repo;
  }
  const seen = new Set<string>();
  for (const l of state.prLinks.values()) if (l.project === project) seen.add(`${l.pr.host}/${l.pr.repo}`.toLowerCase());
  return seen.size === 1 ? [...seen][0] : undefined;
}

/** Every repository known here (`host/owner/repo`, lower case), so `ways#28` can be read without its owner. */
export function knownRepos(state: State, extra: (string | undefined)[] = []): string[] {
  const out = new Set<string>();
  for (const p of state.projects.values()) {
    for (const dir of p.paths ?? []) {
      const repo = originOf(dir);
      if (repo) out.add(repo);
    }
  }
  for (const l of state.prLinks.values()) out.add(`${l.pr.host}/${l.pr.repo}`.toLowerCase());
  for (const r of extra) if (r) out.add(r.toLowerCase());
  return [...out].sort();
}
