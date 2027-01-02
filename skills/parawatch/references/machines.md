# On more than one machine

`parawatch guide machines` prints this page for the installed version.

When `parawatch sync` shows other machines, the human may answer from any of them. Nothing changes in how you ask or wait. Ids then carry the machine (`pc-c3`); use the id the command printed. Attach files in the shared folder (its `attachments` folder is a good place) or in a folder named with `parawatch sync root` that a sync tool keeps in step, so the human's machine can open them. Your home folder and your checkouts are not copied to the other machines, so `ask`, `try` and `edit --attach` refuse files there; copy them over first. An app path given to `try --open` only opens on the machine that has it, so say in the body which machine to try it on.

## Keeping parawatch up to date

When `parawatch doctor` or `status` says the desktop app is older, run `parawatch app update` yourself on that machine; do not ask the human to press Restart to Update. The app restarts (about half a minute with no window) and then brings the command line to its version. The command ends when the new version runs.

## What runs on each machine

`parawatch machine` shows how busy every machine is, what runs there, what waits and why. Look there before you start something heavy. The human can have a queue or a job script of yours shown: `parawatch machine report <name> "<title>" "<command>"`, where the command prints `{ "state": "on" | "paused", "note", "jobs": [{ "title", "state": "working" | "waiting" | "done" | "failed" | "stopped", "why", "who", "pr", "repo", "branch", "with", "progress", "queuedAt", "startedAt", "endedAt", "eta", "note", "url", "id" }] }`. Print your session id as `who` (`$CLAUDE_CODE_SESSION_ID`, `$CODEX_THREAD_ID`), so the human sees whose job it is and can go to you from it. Every field and the rest is in `docs/machines.md` of the parawatch repository. Set up buttons (`parawatch machine action`) only when the human asked for them, and never run `parawatch machine do` yourself: a button is the human's.
