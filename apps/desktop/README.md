# Parawatch desktop

The [parawatch](../../README.md) panel in its own window. It is used daily on macOS, and released for Windows (x64) from 0.3.9. The code has Linux paths, but nobody has built or run it there yet.

- **Two layouts**, switched at the top left or with ⌘1 and ⌘2 (Ctrl on Windows). *Inbox* has the lists on the left, the thing you picked in the middle and the running sessions on the right; the button at the top of that column folds it to a strip, so the card has the room. *Board* has a line per project: what needs you, what runs, what waits on others, what got done today; a tile opens over it. A narrow window shows one thing at a time.
- **For you**: everything that needs you in one list, with a word for what to do: open cards, pull requests to merge or review, deploys to approve, sessions that asked in their chat or wait on a permission prompt. Pick an option, write a note, or press the one button (Done, Looks good); paste or drop a screenshot to attach it. Your answer wakes the agent waiting on that card, and the next thing opens.
- **To do**: cards that only you can do but nothing waits on, and issues assigned to you. The board has them in each project's line, under what needs you, with their number at the top. They do not count toward the badge and never notify.
- **Keyboard**: ↑ and ↓ (or j and k) move in the list, a number picks an option, Enter sends it, r writes a note, Esc goes back.
- **Who asked**: click the name above a card to open that agent's session in the Claude desktop app, with a line about the card on your clipboard to paste there.
- **Running**: every observed session, subagent and `codex exec` job, grouped by project, with the minutes it was active on a timeline that ends now. The arrow on a session, or a double click, opens it.
- **The lanes**, on the board and when nothing needs you: each running session is a line that joins the day's line, thick where it worked in the last hour, with a dot on the day for each pull request that landed. It stays still with reduced motion.
- **Codex conversations**: pick a Codex session or `codex exec` job on this machine to read it as a conversation (messages, the commands it ran, the files it changed) and send it the next message. The message runs as `codex exec resume` with the sandbox and model the session last had, and never waits for an approval. A session that is open in the Codex app or a terminal, or that Codex is working on, takes no message from here until it is free. A Codex session on another machine sharing the folder opens the same way: that machine's app reads it and sends the messages, and it takes messages from other machines only with "Messages from other machines" on in its settings.
- **Answered and closed**: answered cards are under Waiting on others until the agent picks them up; the ones closed today are under Done today. Click one to read it again and open its builds, videos and pictures.
- **Past cards**: every card you answered or closed, with what you answered. The ones no agent has closed yet come first, the closed ones follow under the day they were closed on. Search looks in everything a card says (the question, the choices, your answers, the agent's notes, its id), and the list beside it keeps one project. On the phone it is at the end of Done.
- **Pictures, videos and files**: shown at their own shape in rows that fill the card. Right click one for the system's file menu: Open, Quick Look, Show in Finder, Copy Path, Share. **Copy Comparison** puts what a comparison shows now on the clipboard as one picture, with the names on it: side by side, the slider where its line is, or the one picked; a video gives the frame it is at. On one picture it is **Copy Image**.
- **Settings**: the button beside Refresh, ⌘, or Settings… in the menu bar menu. Appearance (match the system, light, dark), notifications, open at login, and how far back the agents list reaches.
- **Menu bar and dock**: the menu bar icon shows how many cards need you, in an amber bubble beside the P. It moves: a lit stretch runs along each of the P's lanes while agents work. It stays still when nothing happens, or when the system asks for reduced motion; the dock icon carries the same number as a badge (a red dot on the taskbar on Windows). Closing the window keeps the app in the menu bar; Quit is in the menu bar menu.
- **Notifications**: a new card that needs you, and a declared job that failed. Click one to open the card. Turn them off in Settings.
- **Open at login**, in Settings. Started at login, the app waits in the menu bar without opening its window.

The app reads and writes the same store as the CLI (`~/.local/state/parawatch`, or `$PARAWATCH_HOME`) using the CLI's own code, so it does not need the CLI on `PATH`. Agents still use the CLI. While the app runs, the CLI leaves notifications to it.

## Run from source

```
npm install
npm start -w @parawatch/desktop
```

## Build

```
npm run dist -w @parawatch/desktop       # installers in apps/desktop/release
npm run dist:dir -w @parawatch/desktop   # just the app folder, quicker
```

macOS builds are signed ad hoc by default. An ad hoc build runs on the machine that built it, but macOS gives it no notification permission, so alerts fall back to the system notifier and cannot open the card. Sign the build with a certificate from your keychain to get real notifications: `npx electron-builder --config builder.json --dir -c.mac.identity="Your Name (TEAMID)"`. The first card then makes macOS ask whether Parawatch may send notifications. Allow them, with badges on (System Settings → Notifications → Parawatch): once the app has asked, macOS hides the dock badge until you do. To hand the app to someone else, sign it with a Developer ID and notarize it.

### Releases

Pushing a version tag (`git tag v0.3.9 && git push origin v0.3.9`) runs [`.github/workflows/release.yml`](../../.github/workflows/release.yml) on GitHub's machines. It builds the app for macOS (Apple silicon and Intel, signed with a Developer ID and notarized) and Windows (an x64 NSIS installer, not signed yet), checks that each app holds only `dist/` (`scripts/check-package.cjs`), and puts the files on a draft GitHub release for that version, with its CHANGELOG section as notes: the two DMGs and the Windows installer for people to download, and the zips, blockmaps, `latest-mac.yml` and `latest.yml`, which installed copies update themselves from. Publishing the draft also publishes the CLI to npm. The one-time setup (the certificate, the App Store Connect API key) is at the top of the workflow. A pull request that touches the app builds both without signing, to see the build still works.

`npm run release:mac -w @parawatch/desktop` does the macOS half on a Mac instead, with the certificate in its keychain; see the top of [`scripts/release-mac.sh`](scripts/release-mac.sh).

Updates go through `electron-updater` with the GitHub provider in `builder.json`. Packaged macOS builds and the Windows installer update themselves; a development run and Linux say so in Settings. The Windows installer is not signed yet, so Windows shows a SmartScreen warning when it is first opened. `PARAWATCH_DESKTOP_DATA=<folder>` gives a second copy its own settings and single-instance lock, for trying a build next to the one you use (pair it with `PARAWATCH_HOME` for its own store).

The macOS app icon is an Icon Composer document, [`icon/Parawatch.icon`](icon/Parawatch.icon): SVG layers and a JSON description, so the system renders it as Liquid Glass with its light, dark, clear and tinted looks. The lanes have a colour of their own for the dark and tinted looks, where black ones would sink into the tile. electron-builder compiles it with Xcode's `actool` (Xcode 26 or later). Edit it in Icon Composer, which comes with Xcode.

The other icons are drawn in code ([`src/art.ts`](src/art.ts)) with the same layout: the menu bar icon and its animation, the taskbar dot, a flat app icon, and the phone app's, which is a full square because a home screen cuts its own corners. `npm run icon -w @parawatch/desktop` writes `build/icon.png` for the Windows and Linux packages: rendered from `Parawatch.icon` by Icon Composer's `ictool` on a Mac with Xcode, otherwise the flat one.

## Layout

| | |
|--|--|
| `src/main.ts` | Window, menus, menu bar icon, badge, notifications, and the bridge to the store |
| `src/preload.ts` | The small API the page gets on `window.parawatch` |
| `src/renderer.ts` | The page: the shared panel from [`packages/panel`](../../packages/panel), Markdown, toasts |
| `src/settingsView.ts` | The settings screen |
| `src/prefs.ts` | The settings and the values each may take, shared by the window and the app |
| `src/rules.ts` | What counts toward the badge and what deserves a notification |
| `src/updater.ts` | Checking for, downloading and installing new versions |
| `src/logger.ts` | The log file in the system's log folder |
| `scripts/check-package.cjs` | Fails a release whose app holds more than `dist/` |
| `src/art.ts` | App, menu bar and overlay icons, and a small PNG encoder |
