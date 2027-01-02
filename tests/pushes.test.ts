import { describe, expect, it } from "vitest";
import { scanWork } from "../src/adapters/claudeCode.js";
import { branchesSent, sendsBranch } from "../src/adapters/pushes.js";

const names = (cmd: string, out?: string) => branchesSent(cmd, out).map((p) => p.branch);

describe("the branches a command sends", () => {
  it("are read from its words", () => {
    expect(names("git push -u origin fix-login")).toEqual(["fix-login"]);
    expect(names("cd /work/api && git add -A && git -C /work/api push origin HEAD:refs/heads/fix 2>&1 | tail -3")).toEqual(["fix"]);
    expect(names("git push --force-with-lease origin +fix > /tmp/log")).toEqual(["fix"]);
    expect(names("gh workflow run film.yml --ref art/hero -f shot=3")).toEqual(["art/hero"]);
    expect(names("gh workflow run film.yml --ref=art")).toEqual(["art"]);
  });
  it("and from what it printed, with the repository", () => {
    const out = "remote: \nTo github.com:Acme/Game.git\n * [new branch]      HEAD -> fix-login\n   1a2b3c4..5d6e7f8  art -> art\n ! [rejected]        x -> x (fetch first)\n";
    expect(branchesSent("git push", out, "t")).toEqual([
      { branch: "fix-login", repo: "github.com/acme/game", at: "t" },
      { branch: "art", repo: "github.com/acme/game", at: "t" },
    ]);
  });
  it("are none for a deletion, a mention or a variable", () => {
    for (const cmd of ["git push origin --delete fix", "git push origin :fix", "git push --tags", "echo git push origin fix", "git commit -m 'git push origin fix'", "git log -- push", 'rg "gh workflow run x --ref y"', "gh run list --branch fix"]) expect(sendsBranch(cmd), cmd).toBe(false);
    expect(names("git push origin $BRANCH")).toEqual([]);
    expect(names('git push origin "$B"')).toEqual([]);
  });
});

it("a log keeps each branch once, the latest last", () => {
  const use = (id: string, command: string, timestamp: string) => ({ type: "assistant", timestamp, message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
  const result = (id: string, content: string, timestamp: string) => ({ type: "user", timestamp, message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });
  const { pushed } = scanWork([
    use("1", "git push origin a", "1"),
    result("1", "To https://github.com/acme/game.git\n   1a2b3c4..5d6e7f8  a -> a", "2"),
    use("2", "git push origin b", "3"),
    use("3", "git push -q origin a", "4"),
    result("3", "", "5"),
  ]);
  expect(pushed).toEqual([{ branch: "b", repo: undefined, at: "3" }, { branch: "a", repo: "github.com/acme/game", at: "5" }]);
});
