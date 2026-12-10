import fs from "node:fs";
import path from "node:path";
import type { State } from "./state.js";

// The repositories behind projects, so `#12` on a card can link to the right issue or pull request.

/** `host/owner/repo` of a git remote URL (https, ssh or scp-like), lower case. */
export function remoteRepo(url: string): string | undefined {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?([^/:\s]+)[:/](?:\d+\/)?([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : undefined;
}

/** The `origin` remote of a checkout, read from its git config (a worktree points at the main one's). */
export function originOf(dir: string): string | undefined {
  try {
    let git = path.join(dir, ".git");
    if (fs.statSync(git).isFile()) {
      const to = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(git, "utf8"))?.[1]?.trim();
      if (!to) return undefined;
      git = path.resolve(dir, to);
      const common = path.join(git, "commondir");
      if (fs.existsSync(common)) git = path.resolve(git, fs.readFileSync(common, "utf8").trim());
    }
    const config = fs.readFileSync(path.join(git, "config"), "utf8");
    const url = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/.exec(config)?.[1];
    return url ? remoteRepo(url) : undefined;
  } catch {
    return undefined;
  }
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
