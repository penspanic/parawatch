# Machines

Work runs on more than one computer: a desktop that renders, a build machine, something in the cloud. **Machines** shows them together: how busy each one is, what runs there, what waits and why, and what ended or failed lately. It is in the menu on the left of the inbox, behind a button on the board and the phone, and in the terminal as `parawatch machine`.

![Machines: each computer with its load, what runs, what waits and why, and what ended](machines-light.png)

There are three parts, and each works without the next.

## 1. The machine

A machine with the Parawatch app shows by itself, with its CPU, memory, graphics cards and disks. With a [shared folder](sync.md), every machine shows on all of them.

Any other machine is read over SSH, with nothing to install on it:

```
parawatch machine add render-box --ssh render-box
```

It can run macOS, Linux or Windows (with its OpenSSH server) and be anywhere `ssh render-box` works from here without asking for a password. The address, user, port and key go in `~/.ssh/config`, as for any host:

```
Host render-box
  HostName 203.0.113.7
  User ubuntu
  IdentityFile ~/.ssh/render
```

The app reads such a machine once a minute and the one it runs on every half minute. When one stops answering, the page says what `ssh` said and keeps the last numbers, dimmed. A machine with its own app needs no SSH: it is read over SSH only while its app is silent.

## 2. What runs on it

Agent sessions are counted by themselves. For everything else, name a command that prints the jobs:

```
parawatch machine report render-box "Render queue" "python3 /opt/queue/report.py"
parawatch machine report render-box "CI runners" "python3 ~/bin/runners.py" --here --every 300
```

The command runs on the machine itself, or with `--here` on the computer you type this on (to ask a service about the machine, say). It is asked once a minute unless `--every` says otherwise, and has two minutes to answer. `report` runs it once and refuses it when the answer is not right. Any number of reports can be set up for one machine, whatever does the work: Blender, a game engine, a training script, a batch queue.

It prints one JSON object:

```json
{
  "state": "on",
  "note": "",
  "jobs": [
    { "title": "Trailer, shots 4 to 9", "state": "working", "with": "Blender", "who": "Trailer cut",
      "progress": 0.62, "startedAt": "2026-12-30T09:13:00Z", "eta": "2026-12-30T10:29:00Z", "note": "frame 372 of 600" },
    { "title": "Loading screen stills", "state": "waiting", "queuedAt": "2026-12-30T09:38:00Z",
      "why": "The graphics card is taken" },
    { "title": "Trailer, shots 1 to 3", "state": "failed", "endedAt": "2026-12-30T07:49:00Z", "why": "Out of graphics memory" }
  ]
}
```

| Field | |
|--|--|
| `state` | `on`, or `paused` when it takes no new work |
| `note` | why it is paused, or anything to know about it |
| `url` | a page to open |
| `jobs[].title` | required |
| `jobs[].state` | required: `working`, `waiting`, `done`, `failed` or `stopped` |
| `jobs[].why` | what it waits for, or why it failed. The page is worth opening for this line, so fill it in |
| `jobs[].who` | who asked for it: a name, or the id of an agent session, which then shows by its name |
| `jobs[].pr`, `repo`, `branch` | what it works for: a pull request (its URL or `owner/repo#88`), a repository (`owner/repo`) and a branch. They lead to the session when `who` is not known |
| `jobs[].with` | what does it: a program, a runner |
| `jobs[].progress` | 0 to 1 |
| `jobs[].queuedAt`, `startedAt`, `endedAt`, `eta` | ISO dates, or seconds since 1970 |
| `jobs[].note`, `url`, `id` | more to say, a page to open, a name that stays the same between readings |

### The session behind a job

Each job shows the agent session that set it going. Press the name to open that session; a line about the job (what it is, how it stands, its link) is on the clipboard to paste there, so the agent knows which one you mean.

A job script run by an agent can print the session's id as `who`: `CLAUDE_CODE_SESSION_ID` in Claude Code, `CODEX_THREAD_ID` in Codex. What only knows a branch, a CI runner for example, prints `pr`, or `repo` and `branch`. Parawatch then takes the session the pull request is linked to, else the Claude Code session that last pushed the branch or started a workflow on it. When neither says, the job shows without a session.

Only the first 200 jobs are kept. Waiting jobs keep the order they are printed in. When the command fails, its error shows and the jobs stay as last read.

## 3. Buttons

```
parawatch machine action render-box Pause "systemctl --user stop queue"
parawatch machine action render-box Resume "systemctl --user start queue"
```

Each becomes a button on the machine, pressed twice to run. `--here` works as for reports. `parawatch machine do render-box Pause` does the same from the terminal.

A button shows only in the app of the computer it was set up on. Commands stay in that computer's `config.json`; the shared folder carries what was read, never what to run, so nothing that writes to the folder can make a machine run something.

## Taking things away

```
parawatch machine report render-box "Render queue" --remove
parawatch machine action render-box Pause --remove
parawatch machine remove render-box
```

A machine nobody has read for a week leaves the list.
