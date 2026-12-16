# Pull requests

When the [GitHub CLI](https://cli.github.com) is installed and signed in, parawatch reads your open pull requests and the ones asking for your review, on every host `gh` knows (GitHub Enterprise included). It never holds a token of its own. Without `gh`, all of this stays off.

- **Whose it is.** A session links a pull request with `parawatch pr link <url>`. One it opened with `gh pr create` is linked from its log on its own.
- **What it waits on.** Review (and from whom), CI, a failed check, requested changes, a conflict, the merge queue, auto-merge, or the merge itself, and since when. Past a limit per state it shows as stuck.
- **Held by something else.** An approved pull request with green CI that GitHub still will not merge (its `mergeStateStatus` is `BLOCKED`) shows as `merge held` instead of `merge`: a rule other than reviews and CI, or a merge system outside GitHub such as a merge bot with its own approvers, holds it. GitHub does not say who; look at the branch rules or the merge system's own page. It counts as stuck after 8 hours.
- **News wakes the owner.** New reviews, approvals, requested changes, comments, CI results, conflicts, leaving the merge queue without merging, and the merge arrive at the owning project's `wait` like an answer. The desktop app notifies what keeps a pull request from landing, and the landing, unless a session that is still running owns it: that session hears the news itself, and the human sees it on the session.
- **Your turn.** An agent's pull request that waits on you (one linked to a session, opened in a session's log, or written with your `gh` in a registered project's repository, since agents use your account) is raised like a card: green and waiting on your merge, needing a review nobody was asked for, or asking you for one. The merge and the choice of reviewer are yours only in a repository you run (admin or maintain); in someone else's, where you can only write, they wait on its owner, and only a review asked of you is your turn. It shows under "Your turn" at the top of the human's part with a count in the header, under NEEDS YOU in `status`, counts in the menu bar badge, and the desktop app notifies once, with how long it has been ready and the session that opened it. Until you have seen it, the row has a red dot and the section and header count are red, like the app's own badge; once it has been on screen for a moment in the window in front, it is marked seen on every machine, stays in the list as it is, and no longer counts in the menu bar badge or notifies. A review, an approval, requested changes or a comment makes it new again. Merging, approving or closing it on GitHub clears it; nothing to answer in parawatch. It goes away when the pull request merges, closes or goes back to a draft, and CI running again or main moving does not notify again. A draft, CI running or failing, a conflict, requested changes and the merge queue are not your turn. One that is not yours after all (someone else merges it) has an Ignore button on its row, or `parawatch pr ignore <url>`: it leaves your turn and no longer counts as stuck, and waits with the others marked "ignored" until someone reviews or comments on it. The button on that row, or `parawatch pr ignore <url> --undo`, brings it back.
  - It counts once it has waited that way for 10 minutes (`turnMinutes`), so a pull request an agent merges itself once CI passes does not alert. When the session that opened it has ended (claimed `--done`, or archived), it counts at once: no one is left to merge it.
  - For a project whose agents merge their own pull requests (a lead reviews and merges), list it in `agentsMerge`, and none of its pull requests is your turn.
- **Other sources.** A merge bot or a ticket system can record news the same way: `parawatch pr event <url> queue_removed -m "batch 412 failed"`.

GitHub is read when its last reading is older than the interval: by `status`, by a running `wait`, and by the desktop app. `parawatch pr sync` reads it now. Pull requests nobody touched for 60 days are left out unless a session owns them.

## Issues assigned to you

The same reading asks for the open issues assigned to you, on every repository `gh` can see, touched in the last `maxAgeDays`. They are the human's, not an agent's: they wake no agent.

- **Where.** `status` lists them under ISSUES ASSIGNED TO YOU, and the app under "Assigned to you", next to the reviews asked of you, with a count in the header. Each shows who assigned it and when, the latest comment by someone else when there is a newer one, and the project when the repository is one a registered project's folders push to.
- **News.** The desktop app notifies once when an issue is assigned to you, and when someone else comments on one. Clicking the notification shows the issue's row in the window. Issues you assign to yourself, and the ones already assigned when parawatch first reads them, are not news.
- **Set aside.** The archive button on a row, or `parawatch issue aside <issue>`, folds an issue away. It comes back when someone else comments on it, or with `parawatch issue back <issue>`. An issue that is closed or no longer yours drops out on its own.

## Deployments waiting for you

A GitHub Actions job that deploys to an environment with required reviewers stops until a reviewer approves it, and GitHub does not notify the person who started the run, even when that person is the reviewer. So the same reading looks at the repositories of registered projects (the ones their folders push to), once a day finds those with such an environment, and in those asks which runs wait (`actions/runs?status=waiting`) and which of their environments you can approve. With no such repository, nothing more is read; with one, one call per reading.

- **Where.** `status` lists them under DEPLOYS WAITING FOR YOU, `parawatch deploy list` too, and the app under "Deploys to approve" at the top of the human's part, with a count in the header. Each shows the repository and environments, the workflow, who started it, the run's title and how long it waits. They count in the menu bar badge with the cards that need you.
- **Approve.** Approve or Reject on the row, then a second press that names where it goes ("Deploy to production"). `parawatch deploy approve <run id>` and `parawatch deploy reject <run id>` do the same. It uses your `gh`, for every waiting environment you can approve, with the comment "Approved in Parawatch".
- **From the phone.** The phone has no `gh`: its decision goes to the machine that read the deployment, which carries it out and shows "Approving on mac…" until then. If that fails, the row says why and the deployment still waits.
- **News.** The desktop app notifies once when a deployment starts waiting, on every machine, and when an approved one fails. Who approved or rejected it (here or on GitHub) and how the run ended go to Recent.
- The list lives in the event log, not in each machine's GitHub reading, so the phone and other machines see it too. A run that stops waiting another way (cancelled) leaves it.

## From people

GitHub's own notifications are mostly the human's own account at work, because agents use it too: every comment and push an agent makes notifies the human as "author". The same reading asks GitHub for the unread notifications (one more call, plus at most 50 small ones to see who wrote a comment) and keeps the ones another person caused:

- someone asked for the human: a mention, a review or approval requested, an assignment, an invitation, a security alert;
- someone else commented on a thread the human is in, and the thread is not a pull request a session owns (its news goes to the session).

Left out: CI news, the account's own words, bots, and changes that carry no comment.

- **Where.** `status` lists them under FROM PEOPLE ON GITHUB, the app under "From people" at the top of the human's part, with a bell count in the header and on the board. `parawatch news` lists them with their keys.
- **Read.** Opening a row's link, its check button, or `parawatch news done <key>` marks the thread read here and on GitHub. A thread comes back when it has news after that.
- **News.** The desktop app notifies once per new thread or new word on one; the click shows the row.

## Recent

Everything that changed on pull requests and issues in the last day, newest first: merges, CI, reviews, assignments, with the session that owns each. A CI pass on a pull request that then merged is left out, and the same change read by two machines shows once. The app keeps it folded at the bottom ("Recent"); `parawatch news` prints it (`--hours` for more). A merged pull request leaves the list of open ones, so this is where a notification about it lands.

## Notifications

- **Where a click goes.** A notification opens the window at what it was about: the card, the pull request's row (or its line under "Recent" when it is no longer open), the issue, or the thread from a person. When the window does not show it, the page opens in the browser.
- **Fewer of them.** News read late (more than 30 minutes after the reading before it, as after the computer slept) is kept but not notified. Several at once (within a second and a half) are told as one ("5 updates on GitHub and jobs") that opens the recent news; cards always keep their own. The same thing told twice in one burst (an issue comment and the mention in it) is told once.

`config.json` in the store folder changes the defaults (every key is optional):

```json
{
  "github": {
    "enabled": true,
    "intervalMinutes": 5,
    "maxAgeDays": 60,
    "stallHours": { "review": 24, "CI": 2, "merge queue": 6, "merge held": 8, "conflict": 4 },
    "turnMinutes": 10,
    "agentsMerge": ["spill"],
    "cli": "/opt/homebrew/bin/gh"
  }
}
```

GitHub is read every `intervalMinutes`. To see a merge or a review you just made without waiting, press Refresh at the top of the desktop app (it reads GitHub at once, at most every 15 seconds) or run `parawatch pr sync`.

`PARAWATCH_GITHUB=0` turns it off for one command.

Each process finds `gh` on its own `PATH`, or else in the usual install folders (Homebrew, `/usr/local/bin`, `GitHub CLI` under Program Files on Windows). An app opened from Finder does not get the shell's `PATH`; set `cli` when `gh` lives somewhere else. A reading that fails leaves the last good one in place, so another process whose `gh` works reads at once, and pull request news keeps coming. While no reader gets through, the app shows "GitHub is not being read" at the top, `status` says so at the end, and `doctor` names the process that failed and why.
