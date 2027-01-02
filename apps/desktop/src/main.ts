/**
 * Parawatch desktop: the panel in its own window, a menu bar (tray) icon with the count of cards
 * waiting, a dock or taskbar badge, and system notifications. It reads and writes the same event
 * store as the CLI, through the CLI's own code, so it needs nothing else installed.
 */
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { app, autoUpdater as squirrel, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, protocol, shell, systemPreferences, Tray, powerMonitor } from "electron";
import { readClient, recordClient, versionSkew } from "../../../src/core/clients.js";
import { sessionFinder } from "../../../src/core/jobSessions.js";
import { doAction, MachineWatch } from "../../../src/core/ownMachines.js";
import { answerCard, dismissCard, endedSessions, hideRun, holdListeners, makeLead, readState, releaseListeners, ignorePr, markExchangesRead, markPrsSeen, replyToExchange, setIssueAside, UserError } from "../../../src/core/ops.js";
import { CodexWaker, thisMachine } from "../../../src/core/codexWake.js";
import { cardContextLine, inAppUrl, resolveGoto } from "../../../src/core/desktop.js";
import { followEvents } from "../../../src/core/follow.js";
import { markThreadRead, syncGithub } from "../../../src/core/github.js";
import { desktopPidPath } from "../../../src/core/integrate.js";
import { allowedSite, siteForPr } from "../../../src/core/sites.js";
import { allAnswers, cardFiles } from "../../../src/core/state.js";
import { dayStart, type PastQuery } from "../../../src/core/past.js";
import { ExchangeLog } from "../../../src/adapters/exchanges.js";
import { EXCHANGES_KEPT_MS, sessionsOf } from "../../../src/core/exchanges.js";
import { seenInApp } from "../../../src/core/ownExchanges.js";
import { past, snapshot as takeSnapshot } from "../../../src/core/snapshot.js";
import { appendEvent, attachmentsDir, deviceName, homeDir, keepAttachment, sharedDir } from "../../../src/core/store.js";
import { asksFor, decideDeploy } from "../../../src/core/deploys.js";
import { readDevice, syncStatus, touchDevice } from "../../../src/core/sync.js";
import { RelayMirror, relayConfig, takeMirrorLock } from "../../../src/core/relay.js";
import type { PwEvent, Snapshot } from "../../../src/core/types.js";
import { artPng, trayPng, type TrayState } from "./art.js";
import { logger, logPath } from "./logger.js";
import { siteIcon } from "./siteIcons.js";
import { RUN_TITLES, SINCE_HOURS, THEMES, validPref, type AboutInfo, type Prefs, type Theme, type UpdateState } from "./prefs.js";
import { mediaResponse } from "./mediaResponse.js";
import { alertFor, agentsWorking, appUpdateStep, combineAlerts, issueUrl, needsYou, newlyStuck, newlyYourTurn, summary, type Alert } from "./rules.js";
import { readAppUpdateRequest, writeAppUpdateStatus } from "../../../src/core/appUpdate.js";
import { cliState, onCliChange, onCliStuck, updateCli } from "./cliUpdate.js";
import type { ChatState } from "../../../src/core/chatTypes.js";
import { Chats } from "./chat.js";
import { ChatHost, REMOTE_OWNER } from "./chatHost.js";
import { RemoteChats } from "./chatRemote.js";
import { checkNow, freshestBeforeRestart, installNow, preparedForInstall, RELEASES_URL, resumeUnfinished, scheduleUpdates, stopUpdates, updateState } from "./updater.js";
import { clearMarker, installingNotice, interruptedNotice, notPreparedNotice, oneAtATime, readMarker, shipItRunning, startState, stillInstallingNotice, writeMarker } from "./updateInstall.js";

const MEDIA_SCHEME = "pwfile";
const MAX_MEDIA_BYTES = 200 * 1024 * 1024;

/** Open at login lives with the system, not in this file. */
interface Settings extends Omit<Prefs, "openAtLogin"> {
  /** where the window stood; `bounds`, from before 0.4, was for a window one column wide */
  place?: { x: number; y: number; width: number; height: number };
}

const DEFAULTS: Settings = { sinceHours: 6, notify: true, theme: "system", checkUpdates: true, serviceIcons: true, updateCli: true, remoteChat: false, runTitles: "both", wakeCodex: true };
const REPO_URL = "https://github.com/penspanic/parawatch";
/** builder.json's appId */
const APP_ID = "io.github.penspanic.parawatch";

function settingsPath(): string {
  return path.join(app.getPath("userData"), "settings.json");
}

function loadSettings(): Settings {
  try {
    const s = { ...DEFAULTS, ...(JSON.parse(fs.readFileSync(settingsPath(), "utf8")) as Partial<Settings>) };
    if (!THEMES.includes(s.theme)) s.theme = DEFAULTS.theme;
    if (!SINCE_HOURS.includes(s.sinceHours)) s.sinceHours = DEFAULTS.sinceHours;
    if (typeof s.notify !== "boolean") s.notify = DEFAULTS.notify;
    if (typeof s.checkUpdates !== "boolean") s.checkUpdates = DEFAULTS.checkUpdates;
    if (typeof s.serviceIcons !== "boolean") s.serviceIcons = DEFAULTS.serviceIcons;
    if (typeof s.updateCli !== "boolean") s.updateCli = DEFAULTS.updateCli;
    if (typeof s.remoteChat !== "boolean") s.remoteChat = DEFAULTS.remoteChat;
    if (typeof s.wakeCodex !== "boolean") s.wakeCodex = DEFAULTS.wakeCodex;
    if (!RUN_TITLES.includes(s.runTitles)) s.runTitles = DEFAULTS.runTitles;
    return s;
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings(): void {
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
  } catch (err) {
    logger.warn("could not save settings:", err); // a convenience; the app works without them
  }
}

let settings: Settings = DEFAULTS;
let win: BrowserWindow | undefined;
let tray: Tray | undefined;
let latest: Snapshot | undefined;
let lastError: string | undefined;
let quitting = false;
let refreshTimer: NodeJS.Timeout | undefined;
let debounce: NodeJS.Timeout | undefined;
let stopFollowing: (() => void) | undefined;
function pushChat(id: string, state: ChatState): void {
  if (win && !win.isDestroyed()) win.webContents.send("pw:chat", id, state);
}
const chats = new Chats({
  run: (id) => latest?.runs?.find((r) => r.id === id && !r.device),
  push: (id, state, owners) => {
    if (owners.has("window")) pushChat(id, state);
    if (owners.has(REMOTE_OWNER)) chatHost?.pushed(id, state);
  },
});
/** Codex sessions of other machines open in this window */
const remoteChats = new RemoteChats({ push: pushChat, version: (d) => readDevice(d)?.version });
/** this machine's Codex sessions open on other machines; set while a shared folder is */
let chatHost: ChatHost | undefined;
let chatHostTimer: NodeJS.Timeout | undefined;

/** the relay mirror, while this machine shares its folder through a relay */
let relayMirror: { mirror: RelayMirror; unlock: () => void; key: string } | undefined;
let relayTimer: NodeJS.Timeout | undefined;

/** Keep the shared folder in step with the relay while the app runs, when one is set up. */
function keepRelay(): void {
  const check = () => {
    const c = relayConfig();
    const dir = sharedDir();
    const key = c && dir ? `${c.url} ${c.space} ${dir}` : "";
    if (relayMirror && relayMirror.key !== key) {
      relayMirror.mirror.stop();
      relayMirror.unlock();
      relayMirror = undefined;
    }
    if (relayMirror || !c || !dir) return;
    const unlock = takeMirrorLock();
    if (!unlock) return; // `parawatch relay run` has it
    const mirror = new RelayMirror({ dir, config: c, log: (l) => logger.warn(l) });
    relayMirror = { mirror, unlock, key };
    logger.info(`keeping ${dir} in step with ${c.url}`);
    void mirror.run().catch((err) => logger.warn("relay stopped:", err instanceof Error ? err.message : String(err)));
  };
  check();
  relayTimer = setInterval(check, 30_000);
}

/** Answer for this machine's Codex sessions while it shares a folder with others. */
function hostChats(): void {
  const tick = () => {
    if (!sharedDir()) return;
    try {
      chatHost ??= new ChatHost({ chats, allowSend: () => settings.remoteChat });
      chatHost.tick();
    } catch (err) {
      logger.warn("answering other machines' chats failed:", err instanceof Error ? err.message : String(err));
    }
  };
  tick();
  chatHostTimer = setInterval(tick, 1500);
}
/** stuck pull requests and jobs already reported; the first look only learns them */
const stuck = new Set<string>();
/** agents' pull requests already told as waiting on the human's review or merge */
/** when the Refresh button last read GitHub; pressing it again sooner only redraws */
let lastReload = 0;
const RELOAD_EVERY_MS = 15_000;
const turns = new Set<string>();
let stuckPrimed = false;
let githubTimer: NodeJS.Timeout | undefined;
let machineTimer: NodeJS.Timeout | undefined;

// ------------------------------------------------------------------ data

/** Passes news to Codex sessions loaded in the Codex app, which cannot run a wait of their own. */
const codexWaker = new CodexWaker(thisMachine, (l) => logger.info(l));

function wakeCodex(): void {
  if (!settings.wakeCodex) {
    releaseListeners();
    return;
  }
  try {
    holdListeners(codexWaker.tick(readState()).hold);
  } catch (err) {
    logger.warn("passing news to Codex sessions failed:", err instanceof Error ? err.message : String(err));
  }
}

const deciding = new Set<string>();

/** Carry out the decisions on deployments the phone sent to this machine. */
function serveDeployAsks(): void {
  let asks;
  try {
    asks = asksFor(readState());
  } catch {
    return;
  }
  for (const d of asks) {
    if (deciding.has(d.ref.key)) continue;
    deciding.add(d.ref.key);
    void decideDeploy(readState(), d.ref.key, d.ask!.decision)
      .then(() => logger.info(`${d.ask!.decision} ${d.ref.key}, as asked from ${d.ask!.at}`))
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn(`could not carry out the decision on ${d.ref.key}:`, msg);
        try {
          appendEvent(() => ({ type: "deploy.fail", deploy: d.ref.key, error: msg.split("\n").pop()!.slice(0, 200) }));
        } catch {
          // the store is busy; the ask stays and is tried again
        }
      })
      .finally(() => {
        deciding.delete(d.ref.key);
        refresh();
      });
  }
}

/** What the human said to this machine's sessions and what came back. */
const talkLog = new ExchangeLog(EXCHANGES_KEPT_MS);
/** the logs were read once: before that, "nothing was said" would be wrong, here and for the other machines */
let looked = false;

/** Read what the sessions' logs got, then show it. The first look back takes a second or two and holds nothing up. */
function look(): void {
  void talkLog
    .read(Date.now(), readState().replies.values())
    .then(() => {
      looked = true;
      markExchangesRead(seenInApp(talkLog.talks(), powerMonitor.getSystemIdleTime() < 60));
    })
    .catch((err: unknown) => logger.warn("reading what sessions answered failed:", err instanceof Error ? err.message : String(err)))
    .finally(refresh);
}

function refresh(): void {
  wakeCodex();
  serveDeployAsks();
  try {
    latest = takeSnapshot({ sinceHours: settings.sinceHours, closedSince: dayStart(), talks: looked ? talkLog.talks() : undefined });
    lastError = undefined;
    const alerts = [...newlyYourTurn(latest, turns), ...newlyStuck(latest, stuck)];
    if (stuckPrimed && settings.notify) for (const a of alerts) queueAlert(a);
    stuckPrimed = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg !== lastError) logger.error("reading the store failed:", err);
    lastError = msg;
  }
  paintCounts();
  if (win && !win.isDestroyed()) {
    if (latest) win.webContents.send("pw:snapshot", latest);
    win.webContents.send("pw:error", lastError ?? null);
  }
  scheduleRefresh();
}

/** Refresh often while the window is on screen, rarely otherwise; events refresh at once. */
function scheduleRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  const visible = !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  refreshTimer = setTimeout(look, visible ? 10_000 : 60_000);
}

/**
 * Read GitHub through `gh` on the configured interval. News lands as events (which refresh and
 * notify); the snapshot is refreshed anyway so waiting times move.
 */
function watchGithub(): void {
  const tick = async () => {
    try {
      const before = fs.existsSync(path.join(homeDir(), "github.json")) ? fs.statSync(path.join(homeDir(), "github.json")).mtimeMs : 0;
      touchDevice(app.getVersion());
      await syncGithub({ state: readState() });
      const after = fs.existsSync(path.join(homeDir(), "github.json")) ? fs.statSync(path.join(homeDir(), "github.json")).mtimeMs : 0;
      if (after !== before) refresh();
    } catch (err) {
      logger.warn("reading GitHub failed:", err instanceof Error ? err.message : String(err));
    }
  };
  void tick();
  githubTimer = setInterval(() => void tick(), 60_000);
}

/** Read how busy this machine and the ones set up here are, and what runs on them. */
const machines = new MachineWatch(() => latest && sessionFinder(readState(), latest.runs, talkLog.pushes()));
function watchMachines(): void {
  const tick = () =>
    void machines
      .read()
      // out of sight, the next refresh shows it soon enough
      .then((any) => any && win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && refresh())
      .catch((err: unknown) => logger.warn("reading the machines failed:", err instanceof Error ? err.message : String(err)));
  tick();
  machineTimer = setInterval(tick, 10_000);
}

function onEvent(ev: PwEvent): void {
  // every machine reads GitHub itself, so news another machine logged is told here already. A
  // deployment is logged once, by whichever machine read it first, so every machine tells it.
  const echo = (ev.type === "pr.change" || ev.type === "issue.change" || ev.type === "inbox.new") && !!ev.dev && ev.dev !== deviceName();
  const alert = settings.notify && !echo
    ? alertFor(ev, {
        runTitle: (id) => readState().runs.get(id)?.title,
        card: (id) => readState().cards.get(id),
        ownedLive: (key) => {
          const state = readState();
          const session = state.prLinks.get(key)?.session;
          return !!session && !endedSessions(state)(session);
        },
      })
    : undefined;
  if (alert) queueAlert(alert);
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(refresh, 250);
}

/** Alerts that arrive together (one GitHub reading) are held a moment and told as one. */
let alertQueue: Alert[] = [];
let alertTimer: NodeJS.Timeout | undefined;
function queueAlert(a: Alert): void {
  alertQueue.push(a);
  if (alertTimer) return;
  alertTimer = setTimeout(() => {
    alertTimer = undefined;
    const batch = alertQueue;
    alertQueue = [];
    for (const one of combineAlerts(batch)) notifyHuman(one);
  }, 1500);
}

/**
 * A system notification. macOS refuses notifications from an app the user has not allowed yet
 * (or an unsigned build); then the alert goes through the system's own notifier instead, which
 * cannot open the card but still gets the human's attention.
 */
function notifyHuman(alert: Alert): void {
  const fallback = () => {
    if (process.platform !== "darwin") return;
    const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    execFile("osascript", ["-e", `display notification "${esc(alert.body)}" with title "Parawatch" subtitle "${esc(alert.title)}"`], () => {});
  };
  if (!Notification.isSupported()) return fallback();
  const n = new Notification({ title: alert.title, body: alert.body, silent: false });
  n.on("click", () => (alert.card || !alert.focus ? showWindow(alert.card) : showTarget(alert.focus, alert.url)));
  n.on("failed", (_e, error) => {
    logger.warn(`system notification refused (${error}); using the fallback notifier`);
    fallback();
  });
  n.show();
}

// ------------------------------------------------------------------ badge and tray

let overlay: Electron.NativeImage | undefined;

function paintCounts(): void {
  const n = needsYou(latest);
  if (process.platform === "darwin") {
    // a number, not a label: once the app may send notifications, macOS keeps the dock badge as
    // a count that outlives the app, and only setting the count to 0 clears it
    app.setBadgeCount(n);
    if (!n) app.dock?.setBadge("");
  } else if (process.platform === "linux") app.setBadgeCount(n);
  else if (win && !win.isDestroyed()) {
    overlay ??= nativeImage.createFromBuffer(artPng("overlay", 32), { scaleFactor: 2 });
    win.setOverlayIcon(n ? overlay : null, n ? `${n} cards need you` : "");
  }
  if (tray) {
    tray.setToolTip(`Parawatch: ${summary(latest)}`);
    tray.setContextMenu(trayMenu());
    paintTray();
  }
}

function trayMenu(): Menu {
  const u = updateState();
  return Menu.buildFromTemplate([
    { label: "Open Parawatch", click: () => showWindow() },
    { label: summary(latest), enabled: false },
    { type: "separator" },
    ...(u.status === "ready" ? [{ label: `Restart to Update to ${u.version}`, click: () => void restartToUpdate() }, { type: "separator" as const }] : []),
    { label: "Settings…", click: () => openSettings() },
    { label: "Check for Updates…", click: () => void checkForUpdatesByHand() },
    { type: "separator" },
    { label: "Quit Parawatch", role: "quit" },
  ]);
}

// ------------------------------------------------------------------ versions and updates

/** One line on sharing for the settings: the other machines and whether the sync tool is fine. */
async function syncLine(): Promise<AboutInfo["sync"]> {
  const st = await syncStatus().catch(() => undefined);
  if (!st) return undefined;
  const peers = st.peers.map((p) => `${p.name} ${p.connected === true ? "connected" : p.connected === false ? "not connected" : "seen"}`).join(", ") || "no other machine yet";
  const problems = [st.error, st.conflicts.length ? `${st.conflicts.length} conflict copies` : ""].filter(Boolean).join(" · ");
  return { device: st.device, text: `${st.adapter} · ${peers}${problems ? ` · ${problems}` : ""}`, warn: !st.ok || !!problems };
}

async function aboutInfo(): Promise<AboutInfo> {
  const cli = readClient("cli");
  const sync = await syncLine();
  return {
    version: app.getVersion(),
    electron: process.versions.electron ?? "",
    platform: `${process.platform}-${process.arch} ${process.getSystemVersion?.() ?? ""}`.trim(),
    ...(cli ? { cli: { version: cli.version, at: cli.at, path: cli.path } } : {}),
    skew: versionSkew(cli?.version, app.getVersion())?.text,
    cliUpdate: cliState(app.getVersion()),
    logPath: logPath(),
    dataPath: homeDir(),
    ...(sync ? { sync } : {}),
  };
}

/** The app bundle on macOS, the program folder elsewhere, the source folder in development. */
function installedAt(): string {
  if (!app.isPackaged) return app.getAppPath();
  const exe = app.getPath("exe");
  return process.platform === "darwin" ? path.resolve(exe, "..", "..", "..") : path.dirname(exe);
}

let toldReady: string | undefined;

/**
 * Bring the command line to this app's version when the setting is on. An app that has just
 * updated itself starts with an older command line beside it, so this runs a little after start;
 * a development run never touches the installed command line on its own.
 */
function keepCliInStep(why: string): void {
  if (!settings.updateCli || !app.isPackaged) return;
  void updateCli(app.getVersion(), why);
}

/** Tell the settings screen when the command line's update moves on. */
function sendAbout(): void {
  if (win && !win.isDestroyed()) void aboutInfo().then((a) => win?.webContents.send("pw:about", a));
}

/**
 * Show a notification and resolve once it is on screen (or after a moment), so a quit right after
 * it does not swallow it.
 */
function notifyAndWait(alert: { title: string; body: string }): Promise<void> {
  return new Promise((resolve) => {
    const done = () => resolve();
    setTimeout(done, 1500);
    // macOS refuses notifications until the user allows them; then the system's own notifier says it
    const fallback = () => {
      if (process.platform !== "darwin") return done();
      const esc = (x: string) => x.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      execFile("osascript", ["-e", `display notification "${esc(alert.body)}" with title "Parawatch" subtitle "${esc(alert.title)}"`], done);
    };
    if (!Notification.isSupported()) return fallback();
    const n = new Notification({ title: alert.title, body: alert.body, silent: false });
    n.on("show", done);
    n.on("failed", fallback);
    n.show();
  });
}

/**
 * Restart to Update. The install takes about half a minute with nothing on screen, and opening the
 * app again meanwhile makes it fail, so say so first and leave a marker for the next start. Asks
 * that come in while one is going on join it, and none starts once the app is quitting to install.
 */
const restartToUpdate = oneAtATime(restartToUpdateOnce);

/** Set once the app has said it is installing and quit for it. */
let quittingToInstall = false;

async function restartToUpdateOnce(): Promise<void> {
  if (quittingToInstall || updateState().status !== "ready") return;
  const u = await freshestBeforeRestart();
  if (u.status !== "ready" || !u.version) {
    // a newer release came out after the last download: get it, then restart into it
    restartWhenReady = true;
    logger.info(`restart waits for ${u.version ?? "a newer version"} to download`);
    return;
  }
  restartWhenReady = false;
  // the check above hands the file to Squirrel again; quitting before it is unpacked fails the install
  const notReady = await preparedForInstall();
  if (notReady) {
    logger.warn(`not quitting to install ${u.version}: ${notReady}`);
    await notifyAndWait(notPreparedNotice(u.version, notReady));
    return;
  }
  quittingToInstall = true;
  writeMarker(app.getPath("userData"), u.version);
  logger.info(`quitting to install ${u.version}`);
  await notifyAndWait(installingNotice(u.version));
  installNow();
}

/**
 * What an earlier restart to update left behind. Returns true when the app should step aside
 * because the install is still going on.
 */
function checkUnfinishedInstall(): boolean {
  const dir = app.getPath("userData");
  const marker = readMarker(dir);
  const state = startState(marker, app.getVersion());
  if (!marker) return false;
  if (state === "none") {
    logger.info(`now running ${app.getVersion()}; the update to ${marker.version} is done`);
    clearMarker(dir);
    return false;
  }
  if (state === "installing" && process.platform === "darwin" && !shipItStillRunning()) {
    // ShipIt gave up and opened this old version itself
    logger.warn(`the update to ${marker.version} stopped (ShipIt is not running); staying open`);
  } else if (state === "installing") {
    logger.info(`started while ${marker.version} is still being installed; quitting so it can finish`);
    void notifyAndWait(stillInstallingNotice(marker.version)).then(() => app.quit());
    return true;
  }
  logger.warn(`the update to ${marker.version} never finished (asked ${marker.at}); looking for it again`);
  void resumeUnfinished(marker.version);
  return false;
}

/** Whether ShipIt is still installing this app's update. Unknown counts as running. */
function shipItStillRunning(): boolean {
  try {
    return shipItRunning(execFileSync("ps", ["-Ao", "command"], { encoding: "utf8", timeout: 3000 }), APP_ID);
  } catch (err) {
    logger.warn("could not list processes to look for ShipIt:", err);
    return true;
  }
}

/** The human asked to restart while a newer version was still downloading. */
let restartWhenReady = false;

/** The request from `parawatch app update` this app is working on, and the last one it saw. */
let askedToUpdate: string | undefined;
let lastUpdateAsk: string | undefined;
/** A request older than this was left for an app that has since quit or restarted. */
const UPDATE_ASK_MS = 5 * 60_000;

/** Looks for a request from `parawatch app update`; an agent runs it so nobody has to press Restart. */
function lookForUpdateAsk(): void {
  const r = readAppUpdateRequest();
  if (!r || r.id === lastUpdateAsk) return;
  lastUpdateAsk = r.id;
  if (!(Date.now() - Date.parse(r.at) < UPDATE_ASK_MS)) return;
  askedToUpdate = r.id;
  logger.info(`the command line asked to update now (${r.id})`);
  writeAppUpdateStatus({ id: r.id, step: "checking" });
  void checkNow().then(answerUpdateAsk);
}

/** Tells the waiting command how far the update got, and restarts into it once it is ready. */
function answerUpdateAsk(s: UpdateState): void {
  const id = askedToUpdate;
  const step = id ? appUpdateStep(s) : undefined;
  if (!id || !step) return;
  try {
    writeAppUpdateStatus({ id, step, ...(s.version ? { version: s.version } : {}), ...(s.percent !== undefined ? { percent: s.percent } : {}), ...(s.error || s.reason ? { error: s.error ?? s.reason } : {}) });
  } catch (err) {
    logger.warn("could not write the update status:", err);
  }
  if (step === "restarting") {
    askedToUpdate = undefined;
    void restartToUpdate();
  } else if (step === "latest" || step === "off" || step === "error") askedToUpdate = undefined;
}

function onUpdate(s: UpdateState): void {
  answerUpdateAsk(s);
  if (win && !win.isDestroyed()) win.webContents.send("pw:update", s);
  if (tray) tray.setContextMenu(trayMenu());
  buildAppMenu();
  if (s.status === "latest") clearUnfinishedMarker();
  if (s.status === "error") restartWhenReady = false;
  if (s.status === "ready" && restartWhenReady) {
    // once: every check while ready says ready again, and the restart itself checks once more
    restartWhenReady = false;
    void restartToUpdate();
    return;
  }
  if (s.status === "ready" && s.version && toldReady !== s.version) {
    toldReady = s.version;
    logger.info(`update ${s.version} downloaded`);
    const text = s.interrupted ? interruptedNotice(s.version) : { title: `Parawatch ${s.version} is ready`, body: "Restart Parawatch to use it. It also updates when you quit." };
    const n = settings.notify && Notification.isSupported() ? new Notification(text) : undefined;
    n?.on("click", () => openSettings());
    n?.show();
  }
}

/** The check found nothing newer, so an install that never finished is moot (the release is gone). */
function clearUnfinishedMarker(): void {
  const dir = app.getPath("userData");
  if (readMarker(dir)) clearMarker(dir);
}

/** The menu item: look now and say what came of it, even when nothing is new. */
async function checkForUpdatesByHand(): Promise<void> {
  const s = await checkNow();
  const owner = win && !win.isDestroyed() && win.isVisible() ? win : undefined;
  const box = (o: Electron.MessageBoxOptions) => (owner ? dialog.showMessageBox(owner, o) : dialog.showMessageBox(o));
  if (s.status === "ready") {
    const r = await box({ type: "info", message: `Parawatch ${s.version} is ready`, detail: "Restart now to use it, or it updates the next time you quit.", buttons: ["Restart Now", "Later"], defaultId: 0, cancelId: 1 });
    if (r.response === 0) void restartToUpdate();
  } else if (s.status === "available" || s.status === "downloading") {
    await box({ type: "info", message: `Parawatch ${s.version ?? ""} is downloading`.replace("  ", " "), detail: "You will be asked to restart when it is ready.", buttons: ["OK"] });
  } else if (s.status === "latest") {
    await box({ type: "info", message: "Parawatch is up to date", detail: `${app.getVersion()} is the newest version.`, buttons: ["OK"] });
  } else if (s.status === "off") {
    const r = await box({ type: "info", message: "This copy does not update itself", detail: `${s.reason ?? ""}. You have ${app.getVersion()}.`, buttons: ["Open Releases", "OK"], defaultId: 1, cancelId: 1 });
    if (r.response === 0) void shell.openExternal(RELEASES_URL);
  } else if (s.status === "error") {
    const r = await box({ type: "warning", message: "Could not check for updates", detail: s.error ?? "", buttons: ["Open Releases", "OK"], defaultId: 1, cancelId: 1 });
    if (r.response === 0) void shell.openExternal(RELEASES_URL);
  }
}

function openLink(which: string): void {
  if (which === "repo") void shell.openExternal(REPO_URL);
  else if (which === "releases") void shell.openExternal(`${RELEASES_URL}/tag/v${app.getVersion()}`);
  else if (which === "issue") void aboutInfo().then((a) => shell.openExternal(issueUrl(a)));
  else if (which === "logs") {
    if (fs.existsSync(logPath())) shell.showItemInFolder(logPath());
    else void shell.openPath(path.dirname(logPath()));
  } else if (which === "data") void shell.openPath(homeDir());
}

/**
 * The menu bar's menus. On macOS they are the app's own, with About, updates and help that lead to
 * this project; elsewhere the window has no menu bar and the tray menu and settings cover the same.
 */
function buildAppMenu(): void {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  const u = updateState();
  const dev = !app.isPackaged;
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: "about" },
          u.status === "ready"
            ? { label: `Restart to Update to ${u.version}`, click: () => void restartToUpdate() }
            : { label: "Check for Updates…", click: () => void checkForUpdatesByHand() },
          { type: "separator" },
          { label: "Settings…", accelerator: "Cmd+,", click: () => openSettings() },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { label: "Refresh", accelerator: "Cmd+R", click: () => refresh() },
          ...(dev ? [{ role: "toggleDevTools" as const }] : []),
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
      { role: "windowMenu" },
      {
        role: "help",
        submenu: [
          { label: "Parawatch on GitHub", click: () => openLink("repo") },
          { label: `What's New in ${app.getVersion()}`, click: () => openLink("releases") },
          { label: "Report an Issue…", click: () => openLink("issue") },
          { type: "separator" },
          { label: "Show Log File", click: () => openLink("logs") },
          { label: "Show Data Folder", click: () => openLink("data") },
        ],
      },
    ]),
  );
}

// The menu bar icon moves: a lit stretch runs along each lane of the P while agents work. Still
// when nothing happens, and when the system asks for reduced motion.
const TRAY_FPS = 12;
const TRAY_LOOP = 48; // frames, four seconds
const trayFrames = new Map<string, Electron.NativeImage>();
let trayTimer: NodeJS.Timeout | undefined;
let trayFrame = 0;
let trayMode = "";

/**
 * The ink of the icon with a count. A template image is recoloured by the system, but that icon
 * has an amber bubble, so it is drawn in colour. On macOS the menu bar takes its colour from the
 * wallpaper, which an app cannot read, so the P is a grey that reads on light and dark bars.
 */
const MENU_BAR_GREY: [number, number, number] = [142, 142, 147];

function trayImage(s: TrayState, count: number): Electron.NativeImage {
  const mac = process.platform === "darwin";
  const template = mac && count === 0;
  const ink: [number, number, number] = template ? [0, 0, 0] : mac ? MENU_BAR_GREY : nativeTheme.shouldUseDarkColors ? [255, 255, 255] : [0, 0, 0];
  const key = `${s.working}|${s.attention}|${s.phase.toFixed(4)}|${count}|${ink[0]}`;
  let img = trayFrames.get(key);
  if (!img) {
    if (trayFrames.size > 600) trayFrames.clear();
    img = nativeImage.createFromBuffer(trayPng(s, count, 2, ink), { scaleFactor: 2 });
    if (template) img.setTemplateImage(true);
    trayFrames.set(key, img);
  }
  return img;
}

function reducedMotion(): boolean {
  try {
    return systemPreferences.getAnimationSettings().prefersReducedMotion;
  } catch {
    return false;
  }
}

function paintTray(): void {
  if (!tray) return;
  const working = agentsWorking(latest);
  const count = needsYou(latest);
  const attention = count > 0;
  const still = (!working && !attention) || reducedMotion();
  if (still) {
    if (trayTimer) clearInterval(trayTimer);
    trayTimer = undefined;
    tray.setImage(trayImage({ phase: 0.125, working: false, attention }, count));
    return;
  }
  const mode = `${working}|${attention}|${count}`;
  if (trayTimer && mode === trayMode) return; // already moving this way; keep the loop smooth
  trayMode = mode;
  const tick = () => {
    trayFrame = (trayFrame + 1) % TRAY_LOOP;
    tray?.setImage(trayImage({ phase: trayFrame / TRAY_LOOP, working, attention }, count));
  };
  if (trayTimer) clearInterval(trayTimer);
  trayTimer = setInterval(tick, 1000 / TRAY_FPS);
  tick();
}

function createTray(): void {
  tray = new Tray(trayImage({ phase: 0, working: false, attention: false }, 0));
  // on macOS a click opens the menu; elsewhere a click shows the window and the menu is on right-click
  if (process.platform !== "darwin") tray.on("click", () => showWindow());
  const repaint = () => {
    trayFrames.clear();
    trayMode = "";
    paintTray();
  };
  nativeTheme.on("updated", () => {
    if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground());
    repaint();
  });
  paintCounts();
}

// ------------------------------------------------------------------ appearance

// The window's own colours follow nativeTheme: the page's prefers-color-scheme comes from it.
const WINDOW_BG = { light: "#eceef1", dark: "#141619" };

function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? WINDOW_BG.dark : WINDOW_BG.light;
}

function prefs(): Prefs {
  return {
    theme: settings.theme,
    notify: settings.notify,
    openAtLogin: app.getLoginItemSettings().openAtLogin,
    sinceHours: settings.sinceHours,
    checkUpdates: settings.checkUpdates,
    serviceIcons: settings.serviceIcons,
    updateCli: settings.updateCli,
    remoteChat: settings.remoteChat,
    runTitles: settings.runTitles,
    wakeCodex: settings.wakeCodex,
  };
}

/** Change one setting from the window, then tell the window what the settings are now. */
function setPref<K extends keyof Prefs>(key: K, value: unknown): void {
  if (!validPref(key, value)) return;
  if (key === "openAtLogin") {
    // started at login, the app waits in the menu bar instead of opening its window
    app.setLoginItemSettings({ openAtLogin: value as boolean, args: ["--hidden"] });
  } else {
    (settings as unknown as Record<string, unknown>)[key] = value;
    saveSettings();
  }
  if (key === "theme") nativeTheme.themeSource = value as Theme;
  if (key === "sinceHours" || key === "wakeCodex") refresh();
  if (key === "checkUpdates") scheduleUpdates(settings.checkUpdates, onUpdate);
  if (key === "updateCli") keepCliInStep("turned on");
  if (win && !win.isDestroyed()) win.webContents.send("pw:prefs", prefs());
}

function openSettings(): void {
  showWindow();
  const send = () => win!.webContents.send("pw:open-settings");
  if (win!.webContents.isLoading()) win!.webContents.once("did-finish-load", send);
  else send();
}

// ------------------------------------------------------------------ window

function showWindow(card?: string): void {
  if (!win || win.isDestroyed()) createWindow();
  if (win!.isMinimized()) win!.restore();
  win!.show();
  win!.focus();
  if (card) {
    const send = () => win!.webContents.send("pw:focus-card", card);
    if (win!.webContents.isLoading()) win!.webContents.once("did-finish-load", send);
    else send();
  }
  scheduleRefresh();
}

/** Open the window on what a notification was about; a page it no longer shows opens in the browser. */
function showTarget(focus: string, url?: string): void {
  showWindow();
  const send = () => win!.webContents.send("pw:focus", { focus, url });
  if (win!.webContents.isLoading()) win!.webContents.once("did-finish-load", send);
  else send();
}

function startHidden(): boolean {
  if (process.argv.includes("--hidden")) return true;
  return process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin === true;
}

function createWindow(): void {
  const b = settings.place;
  win = new BrowserWindow({
    width: b?.width ?? 1360,
    height: b?.height ?? 860,
    x: b?.x,
    y: b?.y,
    minWidth: 340,
    minHeight: 400,
    title: "Parawatch",
    show: false,
    backgroundColor: windowBackground(),
    // on macOS the strip on top is the title bar, with the window buttons inset at its left
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 18, y: 19 } } : {}),
    icon: process.platform === "darwin" ? undefined : nativeImage.createFromBuffer(artPng("app", 256)),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, "index.html"));
  win.once("ready-to-show", () => {
    if (!startHidden()) win?.show();
  });
  // links and window.open go to the system, never into this window
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("file:")) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });
  const remember = () => {
    if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    settings.place = win.getBounds();
    saveSettings();
  };
  win.on("moved", remember);
  win.on("resized", remember);
  win.on("show", scheduleRefresh);
  win.on("hide", scheduleRefresh);
  // closing the window keeps the app in the menu bar; Quit ends it
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    win?.hide();
  });
}

// ------------------------------------------------------------------ IPC

/** Files the panel may show: the attachments of the cards it was given. */
function allowedMedia(): Set<string> {
  const out = new Set<string>();
  for (const c of latest?.cards ?? []) {
    for (const a of cardFiles(c)) out.add(path.resolve(a));
    for (const { a: ans } of allAnswers(c)) for (const a of ans.attach ?? []) out.add(path.resolve(a));
  }
  return out;
}

let shownMenu: Menu | undefined;
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * The menu for a file, app or URL a card carries, like the one Finder shows: open, Quick Look,
 * show in Finder, copy the path, share. A card's files are on this machine, so there is no download.
 */
function targetMenu(target: string, copy?: { label: string; click: () => void }): Menu {
  const mac = process.platform === "darwin";
  if (URL_RE.test(target)) {
    return Menu.buildFromTemplate([
      { label: "Open Link", click: () => void shell.openExternal(target) },
      { label: "Copy Link", click: () => clipboard.writeText(target) },
      ...(mac ? [{ type: "separator" as const }, { role: "shareMenu" as const, sharingItem: { urls: [target] } }] : []),
    ]);
  }
  const file = path.resolve(target);
  const there = fs.existsSync(file);
  const show = mac ? "Show in Finder" : process.platform === "win32" ? "Show in File Explorer" : "Show in Folder";
  return Menu.buildFromTemplate([
    ...(copy ? [copy, { type: "separator" as const }] : []),
    { label: there ? "Open" : "File not found", enabled: there, click: () => void shell.openPath(file) },
    ...(mac ? [{ label: "Quick Look", enabled: there, click: () => win?.previewFile(file) }] : []),
    { label: show, enabled: there, click: () => shell.showItemInFolder(file) },
    { type: "separator" },
    { label: "Copy Path", click: () => clipboard.writeText(file) },
    ...(mac && there ? [{ type: "separator" as const }, { role: "shareMenu" as const, sharingItem: { filePaths: [file] } }] : []),
  ]);
}

function registerIpc(): void {
  ipcMain.handle("pw:snapshot", () => {
    if (!latest) refresh();
    if (!latest) throw new Error(lastError ?? "no snapshot");
    return latest;
  });
  ipcMain.handle("pw:past", (_e, q: PastQuery) => past(q));
  ipcMain.handle("pw:refresh", () => refresh());
  // the Refresh button: read GitHub now instead of at the next interval, at most every few seconds
  ipcMain.handle("pw:reload", async () => {
    if (Date.now() - lastReload >= RELOAD_EVERY_MS) {
      lastReload = Date.now();
      await syncGithub({ state: readState(), force: true });
    }
    refresh();
  });
  ipcMain.handle("pw:prefs", () => prefs());
  ipcMain.handle("pw:set-pref", (_e, key: keyof Prefs, value: unknown) => setPref(key, value));
  ipcMain.handle("pw:answer", (_e, card: string, reply: { choice?: number; comment?: string; attach?: string[] }) => {
    answerCard(card, { ...reply, by: "human" });
    refresh();
  });
  ipcMain.handle("pw:dismiss", (_e, card: string) => {
    dismissCard(card);
    refresh();
  });
  ipcMain.handle("pw:lead", (_e, project: string, session: string) => {
    makeLead(project, session);
    refresh();
  });
  ipcMain.handle("pw:issue-aside", (_e, key: string, aside: boolean) => {
    setIssueAside(key, aside);
    refresh();
  });
  ipcMain.handle("pw:pr-ignore", (_e, key: string, ignore: boolean) => {
    ignorePr(key, ignore);
    refresh();
  });
  ipcMain.handle("pw:prs-seen", (_e, keys: string[]) => {
    if (!Array.isArray(keys) || keys.some((k) => typeof k !== "string")) return;
    markPrsSeen(keys);
    refresh();
  });
  ipcMain.handle("pw:exchanges-read", (_e, ids: string[]) => {
    if (!Array.isArray(ids) || ids.some((k) => typeof k !== "string")) return;
    markExchangesRead(ids);
    refresh();
  });
  ipcMain.handle("pw:exchange-reply", (_e, id: string, reply: { text?: string; attach?: string[] }) => {
    const x = latest?.exchanges?.find((y) => y.id === id);
    if (!x) throw new UserError("That answer is no longer in the list");
    const said = replyToExchange(x, reply?.text ?? "", reply?.attach);
    refresh();
    return said;
  });
  ipcMain.handle("pw:deploy-decide", async (_e, key: string, decision: "approved" | "rejected") => {
    if (decision !== "approved" && decision !== "rejected") throw new UserError("Approve or reject");
    await decideDeploy(readState(), key, decision);
    refresh();
  });
  ipcMain.handle("pw:inbox-done", async (_e, key: string) => {
    await markThreadRead(key);
    refresh();
  });
  ipcMain.handle("pw:machine-do", async (_e, machine: string, label: string) => {
    if (typeof machine !== "string" || typeof label !== "string") throw new UserError("Say which machine and what to do");
    logger.info(`${label} on ${machine}, as pressed here`);
    try {
      return await doAction(machine, label);
    } finally {
      await machines.read({ force: true, only: machine }).catch(() => false);
      refresh();
    }
  });
  ipcMain.handle("pw:hide-run", (_e, id: string) => {
    hideRun(id);
    refresh();
  });
  ipcMain.handle("pw:goto", async (_e, target: string, about?: string) => {
    const g = resolveGoto(target, readState(), latest && [...latest.runs, ...sessionsOf(latest.exchanges, latest.runs)]);
    const line = g.card ? cardContextLine(g.card) : typeof about === "string" ? about : undefined;
    if (line) clipboard.writeText(line);
    if (g.codex) {
      if (!g.url) throw new UserError(`${g.name} runs on ${g.device}. Open it there in the Codex app.`);
      if (app.getApplicationNameForProtocol("codex://")) {
        await shell.openExternal(g.url);
        return `Opened ${g.name}`;
      }
      clipboard.writeText(`codex resume ${g.session}`);
      throw new UserError(`${g.name} is a Codex session. The command to resume it in a terminal is on your clipboard.`);
    }
    if (!g.url && g.device) throw new UserError(`${g.name} runs on ${g.device}. Open it there, or turn on Remote Control for it in the Claude app to open it from here.`);
    if (!g.url) {
      clipboard.writeText(`claude --resume ${g.session}`);
      throw new UserError(`${g.name} is not a Claude desktop session. The command to resume it in a terminal is on your clipboard.`);
    }
    // a session on another machine opens in the Claude app when it is installed, not in a browser
    const inApp = g.desktop ? undefined : inAppUrl(g.url);
    await shell.openExternal(inApp && app.getApplicationNameForProtocol("claude://") ? inApp : g.url);
    return `Opened ${g.name}`;
  });
  ipcMain.handle("pw:open", async (_e, target: string) => {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) await shell.openExternal(target);
    else {
      const err = await shell.openPath(target);
      if (err) throw new Error(err);
    }
  });
  // answers whether the human picked `copy`, which the page does itself
  ipcMain.handle("pw:target-menu", (e, target: string, copy?: string) => {
    const owner = BrowserWindow.fromWebContents(e.sender);
    if (!owner) return false;
    return new Promise<boolean>((resolve) => {
      // keep the menu alive while it is open; a menu only the popup refers to can be collected
      shownMenu = targetMenu(target, copy ? { label: copy, click: () => resolve(true) } : undefined);
      const menu = shownMenu;
      menu.popup({
        window: owner,
        callback: () => {
          if (shownMenu === menu) shownMenu = undefined;
          // the menu may say it closed before it says what was picked
          setTimeout(() => resolve(false), 500);
        },
      });
    });
  });
  ipcMain.handle("pw:copy-image", (_e, png: ArrayBuffer) =>
    clipboard.write([new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) })]));
  ipcMain.handle("pw:site-icon", async (_e, site: unknown) => {
    if (!settings.serviceIcons) return undefined;
    // only the fixed sites and the hosts of pull requests the store lists
    const hosts = new Set((latest?.prs ?? []).map((p) => siteForPr(p)).filter((s): s is string => !!s).map((s) => new URL(s).host));
    if (!allowedSite(site, hosts)) return undefined;
    return siteIcon(path.join(app.getPath("userData"), "icons"), site);
  });
  ipcMain.handle("pw:about", () => aboutInfo());
  ipcMain.handle("pw:update-cli", () => updateCli(app.getVersion(), "asked from the settings").then(() => aboutInfo()));
  ipcMain.handle("pw:update-state", () => updateState());
  ipcMain.handle("pw:check-updates", () => checkNow());
  ipcMain.handle("pw:install-update", () => restartToUpdate());
  ipcMain.handle("pw:open-link", (_e, which: string) => openLink(String(which)));
  ipcMain.handle("pw:media-url", (_e, file: string) => {
    const p = path.resolve(file);
    if (!allowedMedia().has(p)) return undefined;
    try {
      const st = fs.statSync(p);
      if (!st.isFile() || st.size > MAX_MEDIA_BYTES) return undefined;
    } catch {
      return undefined;
    }
    return `${MEDIA_SCHEME}://media/${encodeURIComponent(p)}`;
  });
  // a session of another machine is read and answered there (chatRemote.ts); one here, here
  ipcMain.handle("pw:chat-open", (_e, id: string) => {
    const r = latest?.runs?.find((x) => x.id === String(id));
    return r?.device ? remoteChats.openChat(r) : chats.openChat(String(id));
  });
  ipcMain.handle("pw:chat-close", (_e, id: string) => (remoteChats.has(String(id)) ? remoteChats.closeChat(String(id)) : chats.closeChat(String(id))));
  ipcMain.handle("pw:chat-send", (_e, id: string, text: string) => (remoteChats.has(String(id)) ? remoteChats.send(String(id), String(text)) : chats.send(String(id), String(text))));
  ipcMain.handle("pw:chat-stop", (_e, id: string) => (remoteChats.has(String(id)) ? remoteChats.stop(String(id)) : chats.stop(String(id))));
  ipcMain.handle("pw:save-attachment", async (_e, data: ArrayBuffer, ext: string) => {
    const dir = attachmentsDir();
    await fs.promises.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join(dir, `pasted-${stamp}.${ext.replace(/[^a-z0-9]/gi, "") || "png"}`);
    await fs.promises.writeFile(file, new Uint8Array(data));
    return file;
  });
  ipcMain.handle("pw:keep-dropped", (_e, file: string) => keepAttachment(String(file)));
}

// ------------------------------------------------------------------ lifecycle

// A second copy for testing can keep its own settings and lock: PARAWATCH_DESKTOP_DATA=<folder>.
if (process.env.PARAWATCH_DESKTOP_DATA) app.setPath("userData", path.resolve(process.env.PARAWATCH_DESKTOP_DATA));

process.on("uncaughtException", (err) => logger.error("uncaught:", err));
process.on("unhandledRejection", (err) => logger.error("unhandled rejection:", err));

protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setName("Parawatch");
  app.on("second-instance", () => showWindow());
  app.on("activate", () => showWindow());
  app.on("before-quit", () => {
    quitting = true;
  });
  // Restart to Update quits through Squirrel on macOS, which sends this instead of before-quit
  // (electron-updater sends it on Windows too). Without it the window's close handler only hides
  // the window, the app never quits and the update waits.
  squirrel.on("before-quit-for-update", () => {
    quitting = true;
  });
  app.on("window-all-closed", () => {
    // stay in the menu bar
  });
  app.on("render-process-gone", (_e, contents, details) => {
    logger.error(`the window's page stopped: ${details.reason} (exit ${details.exitCode})`);
    if (details.reason !== "clean-exit" && win && !win.isDestroyed() && contents === win.webContents) win.reload();
  });
  app.on("child-process-gone", (_e, details) => {
    if (details.reason !== "clean-exit") logger.warn(`${details.type} process stopped: ${details.reason}`);
  });
  app.on("will-quit", () => {
    stopFollowing?.();
    releaseListeners();
    remoteChats.dispose();
    if (relayTimer) clearInterval(relayTimer);
    relayMirror?.mirror.stop();
    relayMirror?.unlock();
    if (chatHostTimer) clearInterval(chatHostTimer);
    chatHost?.dispose();
    chats.dispose();
    stopUpdates();
    if (githubTimer) clearInterval(githubTimer);
    if (machineTimer) clearInterval(machineTimer);
    try {
      if (fs.readFileSync(desktopPidPath(), "utf8").trim() === String(process.pid)) fs.unlinkSync(desktopPidPath());
    } catch {
      // already gone
    }
  });

  void app.whenReady().then(() => {
    settings = loadSettings();
    logger.info(`Parawatch ${app.getVersion()} starting (electron ${process.versions.electron}, ${process.platform}-${process.arch} ${process.getSystemVersion?.() ?? ""}, packaged ${app.isPackaged})`);
    nativeTheme.themeSource = settings.theme;
    // Windows shows a notification only for an app id that its Start menu shortcut carries; the
    // installer gives the shortcut builder.json's appId
    if (process.platform === "win32") app.setAppUserModelId(APP_ID);
    app.setAboutPanelOptions({
      applicationName: "Parawatch",
      applicationVersion: app.getVersion(),
      version: "",
      copyright: "© 2026 penspanic · MIT License",
      credits: "github.com/penspanic/parawatch",
      website: REPO_URL,
    });
    if (checkUnfinishedInstall()) return;
    buildAppMenu();
    // a packaged macOS app shows its Liquid Glass icon; only a development run needs a dock icon
    if (process.platform === "darwin" && !app.isPackaged) app.dock?.setIcon(nativeImage.createFromBuffer(artPng("app", 512)));
    protocol.handle(MEDIA_SCHEME, (req) => {
      const p = decodeURIComponent(new URL(req.url).pathname.slice(1));
      if (!allowedMedia().has(path.resolve(p))) return new Response("not allowed", { status: 403 });
      // with byte ranges, so a video can be moved to any moment (net.fetch of a file sends it whole)
      return mediaResponse(p, req.headers.get("range"));
    });
    try {
      fs.mkdirSync(homeDir(), { recursive: true });
      fs.writeFileSync(desktopPidPath(), String(process.pid));
    } catch (err) {
      logger.warn("could not write the pid file (the CLI will notify as well):", err);
    }
    recordClient({ name: "desktop", version: app.getVersion(), pid: process.pid, log: logPath(), path: installedAt() });
    registerIpc();
    createWindow();
    createTray();
    refresh();
    look();
    stopFollowing = followEvents(onEvent);
    watchGithub();
    watchMachines();
    hostChats();
    keepRelay();
    scheduleUpdates(settings.checkUpdates, onUpdate);
    // a request left before this start is for the app that quit; only newer ones count
    lastUpdateAsk = readAppUpdateRequest()?.id;
    setInterval(lookForUpdateAsk, 2_000);
    onCliChange(sendAbout);
    onCliStuck((title, body) => {
      if (settings.notify && Notification.isSupported()) new Notification({ title, body }).show();
    });
    setTimeout(() => keepCliInStep("the app is newer"), 20_000);
    Notification.isSupported(); // touch the API early so macOS asks for permission on first run
  });
}
