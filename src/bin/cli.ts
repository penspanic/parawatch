#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { Command, Option } from "commander";
import {
  UserError,
  addProject,
  answerCard,
  beatRun,
  claimSession,
  closeCard, dismissCard, endedSessions, handCard, handPr, leadOf, makeLead,
  commentCard,
  inboxScope,
  editCard,
  endRun,
  hideRun,
  unhideRun,
  linkPr,
  listeners,
  listenersFor,
  noteRun,
  openCard,
  prEvent,
  findCard,
  againCard,
  heldBy,
  readInbox,
  readState,
  sameSession,
  sessionSeen,
  type InboxItem,
  removeProject,
  setProjectLang,
  startListening,
  startRun,
  ignorePr, unlinkPr,
  setIssueAside,
  waitInbox,
  type CardInput,
} from "../core/ops.js";
import { callingSession } from "../core/caller.js";
import { decideDeploy, deployLabel, deployViews } from "../core/deploys.js";
import { githubConfig, inboxViews, issueViews, markThreadRead, newsViews, parseIssueRef, readCache, resolvePrRef, syncGithub, prViews } from "../core/github.js";
import { LANGS, langOf } from "../core/lang.js";
import { recordPrompt, type PromptHookInput } from "../core/prompts.js";
import { callingSubagent } from "../adapters/claudeCode.js";
import { digest, digestText, localDate } from "../core/digest.js";
import { deviceName, everywhere, readConfig, readEvents, sharedDir, whenUnlocked, writeConfig } from "../core/store.js";
import { followEvents } from "../core/follow.js";
import { adapterNames, namedPaths, namedRoots, setRoot, setupSync, syncAdapter, syncStatus, touchDevice } from "../core/sync.js";
import { syncText } from "../core/format.js";
import { RelayClient, RelayMirror, joinCode, newKey, readJoinCode, relayConfig, takeMirrorLock, type RelayConfig } from "../core/relay.js";
import { createRelayServer } from "../relay/server.js";
import { collectRuns, shareRunsDue } from "../core/runs.js";
import { askRows, machinesText, cardDetail, cardLine, cardRows, deployRows, inboxLines, inboxRows, issueRows, newsRows, prRows, runsTree, view } from "../core/format.js";
import { chatCheck, hookContext, newsText, notify, removeInstructions, writeInstructions } from "../core/integrate.js";
import { guideText, guideTopics, installSkill, skillSource, skillTargets, uninstallSkill } from "../core/skill.js";
import { recordClient, runningDesktop, versionSkew } from "../core/clients.js";
import { doctor, doctorText } from "../core/doctor.js";
import { checkUpdate, updateLine } from "../core/update.js";
import { packageVersion } from "../core/version.js";
import { cardContextLine, inAppUrl, resolveGoto } from "../core/desktop.js";
import { snapshot } from "../core/snapshot.js";
import { mediaHints } from "../core/media.js";
import { MachineWatch, addMachine, doAction, machineConfigs, machineViews, removeMachine, setAction, setReport } from "../core/ownMachines.js";
import { machineStale } from "../core/machines.js";
import { sessionFinder } from "../core/jobSessions.js";
import { watchCommand } from "../core/watch.js";
import { CODEX_APP } from "../core/codexWake.js";
import { readAppUpdateStatus, requestAppUpdate, waitForAppUpdate } from "../core/appUpdate.js";
import { lastWord, LEFT_OLD_MS, needs, todos, waitingPrs, type NeedKind } from "../core/needs.js";
import { SCHEMA_VERSION, type Card } from "../core/types.js";

const collect = (v: string, prev: string[] = []) => [...prev, v];
const int = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n)) throw new UserError(`"${v}" is not a whole number`);
  return n;
};
const print = (x: unknown) => process.stdout.write(JSON.stringify(x) + "\n");

let caller: { id: string | undefined } | undefined;
/** The agent session running this command, when its runtime says so; the innermost when two do. */
function currentSession(): string | undefined {
  caller ??= { id: callingSession() };
  return caller.id;
}

const VERSION = packageVersion();

/** Where this command line is installed, for the note other copies read. */
function binPath(): string | undefined {
  try {
    return fs.realpathSync(process.argv[1] ?? "");
  } catch {
    return process.argv[1];
  }
}

recordClient({ name: "cli", version: VERSION, path: binPath() });
touchDevice(VERSION);

const program = new Command();
program
  .name("parawatch")
  .description("See what your agents are doing, what needs you, and wake the right agent when you answer.")
  .version(VERSION);

/** Read GitHub when the last reading is old; never fails the command. */
async function refreshGithub(force = false): Promise<void> {
  try {
    await syncGithub({ state: readState(), force });
  } catch (err) {
    if (force) throw err;
  }
}

// ------------------------------------------------------------------ cards

function cardCommand(kind: Card["kind"], name: string, summary: string) {
  return program
    .command(`${name} <title>`)
    .description(summary)
    .requiredOption("-p, --project <name>", "project this card belongs to")
    .option("-t, --task <task>", "task within the project")
    .option("-b, --body <text>", "two or three lines of context")
    .option("--before <[caption=]file>", "the picture, video or sound from before a change; with --after, the human flips between the two in one place (repeatable, in pairs)", collect)
    .option("--after <[caption=]file>", "the one from after the change", collect)
    .option("--attach <[caption=]file>", "image, video, sound or file to look at or listen to, with a short caption shown on it (repeatable)", collect)
    .option("--compare <attachments>", "show these attachments as one comparison the human flips between, by caption, file name or place: \"Before,After\" (repeatable)", collect)
    .option("--grid <columns>", "lay the attachments out in this many columns of one size", int)
    .option("--from <who>", "who is asking (defaults to the calling session's claimed title)")
    .option("--session <id>", "the agent session asking (defaults to the calling session)")
    .option("--since <date>", "when the matter first came up, if earlier (YYYY-MM-DD)")
    .option("--json", "print the card as JSON");
}

/** Options every card kind shares. */
function common(o: Record<string, string | string[] | undefined>) {
  return {
    project: o.project as string,
    task: o.task as string | undefined,
    body: o.body as string | undefined,
    attach: o.attach as string[] | undefined,
    before: o.before as string[] | undefined,
    after: o.after as string[] | undefined,
    compare: o.compare as string[] | undefined,
    optionAttach: o.optionAttach as string[] | undefined,
    grid: o.grid as unknown as number | undefined,
    from: o.from as string | undefined,
    session: (o.session as string | undefined) ?? currentSession(),
    since: o.since as string | undefined,
  };
}

function finishCard(input: CardInput, json?: boolean) {
  const card = openCard(input);
  notify(card);
  if (json) print(card);
  else process.stdout.write(`${card.id}\n`);
  for (const h of mediaHints(card)) process.stderr.write(h + "\n");
}

cardCommand("decide", "ask", "ask the human to decide, or to approve a prepared action")
  .option("-o, --option <text[=file]>", "a choice; with its own picture, video or sound: \"Blue=/abs/blue.png\" (repeatable)", collect)
  .option("-r, --recommend <n>", "the recommended choice, 1-based", int)
  .option("--action <text>", "the exact command or step that runs on yes (options default to Do it / Don't)")
  .option("--preview <file>", "a file with the text the action sends or changes (a message, a diff)")
  .option("--option-attach <choice=attachments>", "show attachments beside a choice: \"2=After\" (repeatable)", collect)
  .action((title: string, o) =>
    finishCard({ kind: "decide", title, ...common(o), options: o.option, recommend: o.recommend, action: o.action, preview: o.preview }, o.json),
  );

cardCommand("try", "try", "ask the human to try a build, watch a video or look at a screen")
  .option("--open <path>", "app, file or URL to open (repeatable)", collect)
  .option("-l, --look <text>", "what to look at")
  .action((title: string, o) => finishCard({ kind: "try", title, ...common(o), open: o.open, look: o.look }, o.json));

/** block and todo take no choices; an agent that gives some is told where they go */
function noChoices(kind: string, o: { option?: string[] }): void {
  if (o.option?.length) throw new UserError(`${kind} has no choices: it is something only the human can do. To ask them to pick, use parawatch ask -p <project> "<question>" -o "<choice>" -o "<choice>"`);
}

cardCommand("block", "block", "something only the human can do, and you are stuck until they do it")
  .addOption(new Option("-o, --option <text>").hideHelp().argParser(collect))
  .action((title: string, o) => {
    noChoices("block", o);
    finishCard({ kind: "block", title, ...common(o) }, o.json);
  });

cardCommand("todo", "todo", "something only the human can do, but nothing waits on it now")
  .addOption(new Option("-o, --option <text>").hideHelp().argParser(collect))
  .action((title: string, o) => {
    noChoices("todo", o);
    finishCard({ kind: "todo", title, ...common(o) }, o.json);
  });

program
  .command("edit <card>")
  .description("change a card: its kind, wording, task, who asked, when it came up, or (before anyone answered) its action, preview and attachments (an empty value clears)")
  .option("-k, --kind <kind>", "decide, try, block or todo")
  .option("--title <text>", "new title")
  .option("-b, --body <text>", "new body")
  .option("-t, --task <task>", "task within the project")
  .option("--from <who>", "who asked")
  .option("--session <id>", "the agent session that asked")
  .option("--since <date>", "when the matter first came up (YYYY-MM-DD)")
  .option("--action <text>", "the exact command or step that runs on yes (only before anyone answered)")
  .option("--preview <file>", "a file with the text the action sends; its text is read again (only before anyone answered)")
  .option("--before <[caption=]file>", "new attachments: the picture, video or sound from before a change; with --after, the human flips between the two in one place (repeatable, in pairs)", collect)
  .option("--after <[caption=]file>", "the one from after the change", collect)
  .option("--attach <[caption=]file>", "replace the attachments with these, captions included (repeatable; only before anyone answered)", collect)
  .option("--no-attach", "remove the attachments (only before anyone answered)")
  .option("--compare <attachments>", "show these attachments as one comparison (repeatable; replaces the comparisons)", collect)
  .option("--option-attach <choice=attachments>", "show attachments beside a choice (repeatable; replaces the ties)", collect)
  .option("--grid <columns>", "lay the attachments out in this many columns (0 for the usual rows)", int)
  .option("--json", "print the card as JSON")
  .action((id: string, o) => {
    const card = editCard(id, {
      kind: o.kind,
      title: o.title,
      body: o.body,
      task: o.task,
      from: o.from,
      session: o.session,
      since: o.since,
      action: o.action,
      preview: o.preview,
      attach: o.attach === false ? [] : o.attach,
      before: o.before,
      after: o.after,
      compare: o.compare,
      optionAttach: o.optionAttach,
      grid: o.grid,
    });
    if (o.json) print(card);
    else process.stdout.write(cardLine(card) + "\n");
    for (const h of mediaHints(card)) process.stderr.write(h + "\n");
  });

program
  .command("goto <target>")
  .description("open the agent session behind a card, a pull request (URL, owner/repo#N, repo#N) or a session id in the Claude desktop app, or the Codex app for a Codex thread")
  .option("--copy", "also put a line about the card on the clipboard, to paste into that session")
  .option("--print", "print the link instead of opening it")
  .action((target: string, o) => {
    const state = readState();
    const g = resolveGoto(target, state, collectRuns(state, { sinceHours: 24, includeEnded: true }));
    if (o.copy && g.card) {
      const line = cardContextLine(g.card);
      try {
        execFileSync("pbcopy", { input: line });
      } catch {
        process.stderr.write(`parawatch: could not copy to the clipboard; the line is: ${line}\n`);
      }
    }
    if (g.codex && !g.url) throw new UserError(`${g.name} runs on ${g.device}. Open it there in the Codex app.`);
    if (!g.url && g.device) throw new UserError(`${g.name} runs on ${g.device}. Open it there, or turn on Remote Control for it in the Claude app to open it from here.`);
    if (!g.url) throw new UserError(`${g.name} is not a Claude desktop session. In a terminal: claude --resume ${g.session}`);
    if (o.print) {
      process.stdout.write(g.url + "\n");
      return;
    }
    if (g.codex) {
      try {
        if (process.platform === "win32") execFileSync("rundll32", ["url.dll,FileProtocolHandler", g.url], { stdio: "ignore" });
        else execFileSync(process.platform === "darwin" ? "open" : "xdg-open", [g.url], { stdio: "ignore" });
      } catch {
        throw new UserError(`${g.name} is a Codex session, and no Codex app opened it. In a terminal: codex resume ${g.session}`);
      }
      process.stdout.write(`Opened ${g.name}\n`);
      return;
    }
    // a session on another machine opens in the Claude app when macOS has it, else in a browser
    const inApp = process.platform === "darwin" && !g.desktop ? inAppUrl(g.url) : undefined;
    if (inApp) {
      try {
        execFileSync("open", [inApp], { stdio: "ignore" });
      } catch {
        execFileSync("open", [g.url]);
      }
    } else if (process.platform === "win32") {
      // cmd start would cut the link at its &
      execFileSync("rundll32", ["url.dll,FileProtocolHandler", g.url]);
    } else execFileSync(process.platform === "darwin" ? "open" : "xdg-open", [g.url]);
    process.stdout.write(`Opened ${g.name}${g.desktop?.archived ? " (archived)" : ""}\n`);
  });

program
  .command("answer <card>")
  .description("answer a card (this is what wakes the waiting agent)")
  .option("-c, --choice <n>", "chosen option, 1-based", int)
  .option("-m, --comment <text>", "free text")
  .option("--attach <file>", "a screenshot or file (repeatable)", collect)
  .option("--by <who>", "who answers", "human")
  .action((id: string, o) => answerCard(id, { choice: o.choice, comment: o.comment, attach: o.attach, by: o.by }));

program
  .command("comment <card> <text>")
  .description("add a comment to a card")
  .option("--by <who>", "who comments (use 'human' to wake the agent)", "agent")
  .action((id: string, text: string, o) => {
    commentCard(id, text, o.by);
    const card = findCard(readState(), id);
    if (o.by !== "human" && card?.status === "answered") {
      process.stderr.write(`${card.id} stays with you: this is a note, the human is not asked again. To put the card back in front of them: parawatch again ${card.id} "<what is new>"\n`);
    }
  });

program
  .command("again <card> <news>")
  .description("put an answered card back in front of the human, with what is new; whatever is not given stays as it was")
  .option("--title <title>", "a new question, when it changed")
  .option("-b, --body <text>", "new context instead of the old")
  .option("-o, --option <text[=file]>", "a choice, instead of the old ones; with its own picture: \"Blue=/abs/blue.png\" (repeatable)", collect)
  .option("-r, --recommend <n>", "the recommended choice, 1-based", int)
  .option("--before <[caption=]file>", "the picture, video or sound from before a change; with --after, the human flips between the two in one place (repeatable, in pairs)", collect)
  .option("--after <[caption=]file>", "the one from after the change", collect)
  .option("--attach <[caption=]file>", "what to look at now, instead of the old attachments (repeatable)", collect)
  .option("--compare <attachments>", "show these attachments as one comparison the human flips between, by caption, file name or place (repeatable)", collect)
  .option("--option-attach <choice=attachments>", "show attachments beside a choice: \"2=After\" (repeatable)", collect)
  .option("--grid <columns>", "lay the attachments out in this many columns of one size", int)
  .option("--open <path>", "app, file or URL to open now (repeatable)", collect)
  .option("-l, --look <text>", "what to look at")
  .option("--action <text>", "the exact command or step that runs on yes")
  .option("--preview <file>", "a file with the text the action sends or changes")
  .option("--json", "print the card as JSON")
  .action((id: string, news: string, o) => {
    const card = againCard(
      id,
      news,
      { title: o.title, body: o.body, options: o.option, recommend: o.recommend, attach: o.attach, before: o.before, after: o.after, compare: o.compare, optionAttach: o.optionAttach, grid: o.grid, open: o.open, look: o.look, action: o.action, preview: o.preview },
      currentSession(),
    );
    notify(card, news.trim());
    if (o.json) print(card);
    else process.stdout.write(cardLine(card) + "\n");
    for (const h of mediaHints(card)) process.stderr.write(h + "\n");
  });

program
  .command("close <card>")
  .description("close a card once it has been acted on")
  .option("-n, --note <text>", "what was done")
  .action((id: string, o) => closeCard(id, o.note));

program
  .command("dismiss <card>")
  .description("close a card that no longer matters, without answering it; the agent that asked is told")
  .option("-n, --note <text>", "why, for the agent")
  .action((id: string, o) => dismissCard(id, o.note));

program
  .command("hand <target> <session>")
  .description("give a card or a pull request to another session (id prefix, 6+ characters); that session is told once")
  .action((target: string, session: string) => {
    if (/#\d+$|:\/\//.test(target)) {
      const ref = resolvePrRef(target);
      handPr(ref, session);
      process.stdout.write(`${ref.repo}#${ref.number} → ${session.slice(0, 8)}\n`);
      return;
    }
    const card = handCard(target, session);
    process.stdout.write(`${card.id} → ${session.slice(0, 8)}\n`);
  });

program
  .command("lead <project> [session]")
  .description("make a session the project's lead: it gets what no session owns there, and what ended sessions left (defaults to the calling session)")
  .action((project: string, session: string | undefined) => {
    const id = session ?? currentSession();
    if (!id) throw new UserError("no session id given and none found in the environment (CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID)");
    const r = makeLead(project, id);
    process.stdout.write(`${r.session.slice(0, 8)} leads ${project}${r.handed.length ? `; handed ${r.handed.join(", ")}` : ""}\n`);
  });

program
  .command("show <card>")
  .description("show one card with its answers")
  .option("--json", "JSON output")
  .action((id: string, o) => {
    const card = findCard(readState(), id);
    if (!card) throw new UserError(`no card "${id}"`);
    if (o.json) {
      print(card);
      return;
    }
    const waits = card.status === "closed" ? [] : listenersFor(card, listeners());
    const state = readState();
    const ended = endedSessions(state);
    const noOne = card.status !== "closed" && (!card.session || ended(card.session)) && !leadOf(state, ended)(card.project);
    const delivery =
      card.status === "closed"
        ? ""
        : noOne
          ? `\nDelivery: no session gets an answer (${card.session ? "its session has ended" : "no session opened it"}, and ${card.project} has no lead). Pick a lead with parawatch lead ${card.project} <session>, or hand it on with parawatch hand ${card.id} <session>.`
          : waits.length
          ? `\nDelivery: an agent is waiting (${waits.map((l) => (l.via === CODEX_APP ? "its Codex app thread, through the Parawatch app" : l.consumer)).join(", ")}); an answer wakes it now.`
          : "\nDelivery: no agent is waiting; an answer is kept until the agent next checks (its next turn, or its next wait).";
    process.stdout.write(cardDetail(card) + delivery + "\n");
  });

program
  .command("cards")
  .description("list cards (open and answered by default)")
  .option("-p, --project <name>", "only this project")
  .option("-a, --all", "include closed cards")
  .option("--json", "JSON output")
  .action((o) => {
    const cards = [...readState().cards.values()].filter((c) => (o.all || c.status !== "closed") && (!o.project || c.project === o.project));
    if (o.json) print({ v: SCHEMA_VERSION, cards });
    else process.stdout.write(cards.length ? cardRows(cards, view()).join("\n") + "\n" : "No cards.\n");
  });

// ------------------------------------------------------------------ inbox

function inboxOptions(c: Command) {
  return c
    .option("-p, --project <name>", "this project instead of the claimed one; outside a session, everything in it")
    .option("--card <id>", "only answers to this card")
    .option("--as <consumer>", "cursor name (defaults to the session; outside a session, the project with -p)")
    .option("--json", "JSON output");
}

inboxOptions(
  program
    .command("wait")
    .description("block until the human answers or a linked pull request has news, print it and exit. In an agent session it reads that session's own cards and pull requests"),
)
  .option("--timeout <seconds>", "give up after this long (exit code 2); 0 waits forever", int, 0)
  .action(async (o) => {
    const session = currentSession();
    const { consumer, filter } = inboxScope(o, session);
    startListening({ consumer, project: filter.project, card: filter.card, session, ...(filter.session ? { scope: "session" as const } : {}) });
    const stopFresh = keepFresh();
    const items = await waitInbox(consumer, filter, o.timeout * 1000);
    stopFresh();
    if (!items.length) {
      process.exitCode = 2;
      return;
    }
    if (o.json) print({ v: SCHEMA_VERSION, items });
    else process.stdout.write(inboxLines(items, readState()).join("\n") + "\n");
  });

/**
 * While a wait runs, keep GitHub fresh so news on linked pull requests wakes it, and tell the
 * other machines what runs here. Returns the stop.
 */
function keepFresh(): () => void {
  const tick = () => {
    void refreshGithub();
    if (shareRunsDue()) collectRuns(readState(), { sinceHours: 6 });
  };
  tick();
  const timer = setInterval(tick, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}

inboxOptions(program.command("inbox").description("print unhandled answers without waiting"))
  .option("--peek", "do not mark them as seen")
  .action((o) => {
    const { consumer, filter } = inboxScope(o, currentSession());
    const items = readInbox(consumer, filter, !o.peek);
    if (o.json) print({ v: SCHEMA_VERSION, items });
    else if (items.length) process.stdout.write(inboxLines(items, readState()).join("\n") + "\n");
  });

program
  .command("watch")
  .description("stream every new event as one JSON line (for plugins and monitors)")
  .option("--from <seq>", "replay events after this sequence number first (in every machine's log)", int)
  .action(async (o) => {
    followEvents(print, o.from === undefined ? undefined : everywhere(o.from, readEvents()));
    await new Promise(() => {});
  });

// ------------------------------------------------------------------ runs

program
  .command("runs")
  .description("agents seen in their logs, grouped by project")
  .option("-p, --project <name>", "only this project")
  .option("--since <hours>", "look at logs touched in the last N hours", int, 6)
  .option("-a, --all", "include runs that ended a while ago")
  .option("--runtime <name>", "only this adapter (repeatable)", collect)
  .option("--every", "list each run of a scheduled task instead of one row per task")
  .option("-w, --wide", "show runtime and ids")
  .option("--json", "JSON output")
  .action((o) => {
    const runs = collectRuns(readState(), { sinceHours: o.since, project: o.project, includeEnded: o.all, runtimes: o.runtime, keepRepeats: o.every });
    if (o.json) print({ v: SCHEMA_VERSION, runs });
    else process.stdout.write((runs.length ? runsTree(runs, view({ wide: o.wide, all: o.all })) : "Nothing running.") + "\n");
  });

const run = program.command("run").description("report a job that leaves no agent log");
run
  .command("start <title>")
  .requiredOption("-p, --project <name>", "project")
  .option("-t, --task <task>", "task")
  .option("--parent <id>", "the run that started this one (defaults to the calling session)")
  .option("--heartbeat <seconds>", "count the run as stalled after this long without a beat, a note or log output", int)
  .option("--log <file>", "a log file the job writes; each change counts as a beat")
  .action((title: string, o) => {
    process.stdout.write(startRun({ title, project: o.project, task: o.task, parent: o.parent ?? currentSession(), heartbeat: o.heartbeat, log: o.log }) + "\n");
  });
run
  .command("watch <title>")
  .description("run a command as a declared run: it starts now, stays alive while the command runs, and ends with the command's exit code")
  .requiredOption("-p, --project <name>", "project")
  .option("-t, --task <task>", "task")
  .option("--parent <id>", "the run that started this one (defaults to the calling session)")
  .option("--heartbeat <seconds>", "count the run as stalled after this long without output from the command", int)
  .allowExcessArguments(false)
  .argument("<command...>", "the command and its arguments, after --")
  .action(async (title: string, command: string[], o) => {
    const id = startRun({ title, project: o.project, task: o.task, parent: o.parent ?? currentSession(), heartbeat: o.heartbeat });
    process.stderr.write(`parawatch: run ${id} started\n`);
    const code = await watchCommand(id, command, o.heartbeat);
    process.exit(code);
  });
run.command("note <id> <text>").description("say how it is going (also counts as a beat)").action((id: string, text: string) => noteRun(id, text));
run.command("beat <id>").description("say it is still alive").action((id: string) => beatRun(id));
run
  .command("end <id>")
  .option("--failed", "it failed")
  .option("-n, --note <text>", "how it ended")
  .action((id: string, o) => endRun(id, o.failed ? "failed" : "done", o.note));

run
  .command("hide <id>")
  .description("hide a run from the lists until it does something new (id or its first 6+ characters; `runs --all` still shows it)")
  .action((id: string) => void process.stdout.write(`hidden ${hideRun(id)}\n`));
run
  .command("unhide <id>")
  .description("show a hidden run again")
  .action((id: string) => void process.stdout.write(`shown ${unhideRun(id)}\n`));

program
  .command("claim [session]")
  .description("say which project and task an agent session works on (id prefix, 6+ characters; defaults to the calling session)")
  .option("-p, --project <name>", "project (may be left out once the session has claimed one)")
  .option("-t, --task <task>", "task: a ticket key, a PR, a short name")
  .option("--role <role>", "for example lead or worker")
  .option("--title <title>", "name to show")
  .option("--kind <kind>", "'scheduled' for a session a schedule starts again and again")
  .option("--done <summary>", "the work is finished; one line on how it ended")
  .action((session: string | undefined, o) => {
    let id = session ?? currentSession();
    if (!id) throw new UserError("no session id given and none found in the environment (CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID)");
    // a subagent runs with its session's id; its claim is its own, not a new name for the session
    if (!session && process.env.CLAUDE_CODE_SESSION_ID === id) id = callingSubagent(id, /\bparawatch\b.*\bclaim\b/) ?? id;
    if (o.kind !== undefined && o.kind !== "scheduled") throw new UserError("--kind can only be 'scheduled'");
    // a lead that says done stops leading: say so, since it may only have finished one task
    const before = o.done?.trim() ? readState() : undefined;
    const ledBefore = before ? leadOf(before, endedSessions(before))(o.project?.trim() || before.claims.find((x) => sameSession(x.session, id))?.project) : undefined;
    const c = claimSession({ session: id, project: o.project, task: o.task, role: o.role, title: o.title, kind: o.kind, done: o.done });
    // a new lead: earlier leads of the project step down, and it takes what no session got
    const handed = o.role === "lead" && !c.done ? makeLead(c.project, id).handed : [];
    process.stdout.write(`${id.slice(0, 8)} → ${c.project}${c.task ? ` / ${c.task}` : ""}${c.role ? ` (${c.role})` : ""}${c.done ? " · done" : ""}${handed.length ? `; handed ${handed.join(", ")}` : ""}\n`);
    const held = c.done ? heldBy(id) : [];
    if (held.length) {
      process.stdout.write(
        `The human answered ${held.map((x) => x.id).join(", ")} and ${held.length === 1 ? "it is" : "they are"} still with you. ` +
          `Close what is handled (parawatch close <card> -n "<what was done>") and put back what they should look at again (parawatch again <card> "<what is new>").\n`,
      );
    }
    if (c.done && ledBefore && sameSession(ledBefore, id)) {
      process.stdout.write(
        `This session no longer leads ${c.project}: what no session owns there now waits in parawatch until a session claims --role lead.\n` +
          `If it goes on working, claim its next work instead of --done: parawatch claim -p ${c.project} -t <task> --role lead\n`,
      );
    }
  });

// ------------------------------------------------------------------ pull requests

const pr = program.command("pr").description("pull requests and what they wait on (reads GitHub through gh)");
pr.command("link <pr>")
  .description("say this pull request belongs to the calling session: news on it wakes the session's wait")
  .option("-p, --project <name>", "project (defaults to the session's claim)")
  .option("-t, --task <task>", "task (defaults to the session's claim)")
  .option("--session <id>", "the owning session (defaults to the calling session)")
  .action((ref: string, o) => {
    const r = resolvePrRef(ref);
    const session = o.session ?? currentSession();
    linkPr({ pr: r, session, project: o.project, task: o.task });
    process.stdout.write(`${r.repo}#${r.number} → ${session ? session.slice(0, 8) : o.project ?? "no session"}\n`);
  });
pr.command("unlink <pr>")
  .description("stop news on a pull request you have set aside: it wakes no one until someone links it again")
  .action((ref: string) => unlinkPr(resolvePrRef(ref).key));
pr.command("ignore <pr>")
  .description("the human says a pull request on their turn is not theirs to review or merge: it leaves their turn until someone reviews or comments")
  .option("--undo", "bring it back to the human's turn")
  .action((ref: string, o) => ignorePr(resolvePrRef(ref).key, !o.undo));
pr.command("list")
  .description("open pull requests you wrote or are asked to review, with what each waits on")
  .option("-p, --project <name>", "only this project")
  .option("--offline", "do not read GitHub, show the last reading")
  .option("--json", "JSON output")
  .action(async (o) => {
    if (!o.offline) await refreshGithub();
    const state = readState();
    const runs = collectRuns(state, { sinceHours: 72 });
    let prs = prViews(readCache(), state, runs);
    if (o.project) prs = prs.filter((p) => p.project === o.project);
    if (o.json) print({ v: SCHEMA_VERSION, prs });
    else process.stdout.write(prs.length ? prRows(prs, view()).join("\n") + "\n" : githubNote() ?? "No open pull requests.\n");
  });
const issue = program.command("issue").description("issues assigned to you on GitHub (read through gh); they wake no agent");
issue
  .command("list")
  .description("open issues assigned to you, with who assigned each and the latest word from someone else")
  .option("-p, --project <name>", "only this project")
  .option("-a, --all", "include the ones set aside")
  .option("--offline", "do not read GitHub, show the last reading")
  .option("--json", "JSON output")
  .action(async (o) => {
    if (!o.offline) await refreshGithub();
    let issues = issueViews(readCache(), readState());
    if (o.project) issues = issues.filter((i) => i.project === o.project);
    if (!o.all) issues = issues.filter((i) => !i.aside);
    if (o.json) print({ v: SCHEMA_VERSION, issues });
    else process.stdout.write(issues.length ? issueRows(issues, view()).join("\n") + "\n" : githubNote() ?? "No open issues assigned to you.\n");
  });
issue
  .command("aside <issue>")
  .description("fold an issue away: it comes back when someone else comments on it")
  .action((ref: string) => setIssueAside(issueKey(ref), true));
issue
  .command("back <issue>")
  .description("bring back an issue you set aside")
  .action((ref: string) => setIssueAside(issueKey(ref), false));

const deploy = program.command("deploy").description("GitHub Actions deployments waiting for your approval, in the repositories of registered projects");
deploy
  .command("list", { isDefault: true })
  .description("deployments waiting for you: where to, what, who started it and how long it waits")
  .option("-p, --project <name>", "only this project")
  .option("--offline", "do not read GitHub, show the last reading")
  .option("--json", "JSON output")
  .action(async (o) => {
    if (!o.offline) await refreshGithub();
    let deploys = deployViews(readState());
    if (o.project) deploys = deploys.filter((d) => d.project === o.project);
    if (o.json) print({ v: SCHEMA_VERSION, deploys });
    else process.stdout.write(deploys.length ? deployRows(deploys, view()).join("\n") + "\n" + "  approve: parawatch deploy approve <run id>   reject: parawatch deploy reject <run id>\n" : githubNote() ?? "No deployments wait for you.\n");
  });
for (const [name, decision, what] of [
  ["approve", "approved", "approve"],
  ["reject", "rejected", "reject"],
] as const) {
  deploy
    .command(`${name} <run>`)
    .description(`${what} a waiting deployment with your gh (the run id, owner/repo#id or its URL)`)
    .action(async (ref: string) => {
      const d = await decideDeploy(readState(), ref, decision);
      process.stdout.write(`${decision === "approved" ? "Approved" : "Rejected"}: ${deployLabel(d.ref)} run ${d.ref.run} (${d.ref.url})\n`);
    });
}

const news = program.command("news").description("GitHub news: notifications from other people, and what changed on pull requests and issues lately");
news
  .command("list", { isDefault: true })
  .description("notifications someone else sent you, then the recent changes, newest first")
  .option("-p, --project <name>", "only this project")
  .option("--hours <n>", "how far back the recent changes go", "24")
  .option("--offline", "do not read GitHub, show the last reading")
  .option("--json", "JSON output")
  .action(async (o) => {
    if (!o.offline) await refreshGithub();
    const state = readState();
    const hours = Number(o.hours);
    if (!(hours > 0)) throw new UserError(`--hours takes a number above 0, not "${o.hours}"`);
    const runs = collectRuns(state, { sinceHours: 72 });
    let inbox = inboxViews(readCache(), state);
    let recent = newsViews(state, new Date(Date.now() - hours * 3_600_000).toISOString(), runs);
    if (o.project) {
      inbox = inbox.filter((t) => t.project === o.project);
      recent = recent.filter((n) => n.project === o.project);
    }
    if (o.json) {
      print({ v: SCHEMA_VERSION, inbox, news: recent });
      return;
    }
    const v = view();
    const out: string[] = [];
    if (inbox.length) out.push(`FROM PEOPLE ON GITHUB  ${inbox.length}`, ...inboxRows(inbox, v, Date.now(), "  "), "  mark one read: parawatch news done <key>", "");
    out.push(recent.length ? `RECENT  ${recent.length}` : `Nothing changed in the last ${hours} hours.`, ...newsRows(recent, v, Date.now(), "  "));
    const note = githubNote();
    process.stdout.write((note ?? "") + out.join("\n") + "\n");
  });
news
  .command("done <key>")
  .description("mark a notification read, here and on GitHub (the key is the host:id `news` shows)")
  .action(async (key: string) => {
    const r = await markThreadRead(key);
    if (!r.onGithub) process.stderr.write("parawatch: GitHub did not take it; it is read here only\n");
  });

function issueKey(ref: string): string {
  const r = parseIssueRef(ref);
  if (!r) throw new UserError(`"${ref}" is not an issue: give a URL or owner/repo#N`);
  return r.key;
}

pr.command("sync")
  .description("read GitHub now")
  .action(async () => {
    const c = await syncGithub({ state: readState(), force: true });
    if (c.error) process.stderr.write(`parawatch: ${c.error}\n`);
    process.stdout.write(`${c.prs.filter((p) => p.state === "open").length} open pull requests on ${(c.hosts ?? []).join(", ") || "no host"}\n`);
  });
pr.command("event <pr> <change>")
  .description("record news another tool saw on a pull request (a merge bot, a ticket system); it wakes the owner like GitHub's own")
  .option("-m, --text <text>", "what happened")
  .option("--by <who>", "who did it")
  .action((ref: string, change: string, o) => prEvent(resolvePrRef(ref), change, { text: o.text, by: o.by }));

function githubNote(): string | undefined {
  if (!githubConfig().enabled) return "GitHub is turned off in config.json.\n";
  const c = readCache();
  if (c.hosts && !c.hosts.length && !c.unreachable) return "GitHub: gh is not installed or not signed in (gh auth login).\n";
  return undefined;
}

program
  .command("digest")
  .description("what each session did on a day: work claimed, cards, jobs, pull request news, how it ended")
  .option("-d, --date <YYYY-MM-DD>", "the day (default: today)")
  .option("-p, --project <name>", "only this project")
  .option("--json", "JSON output")
  .action((o) => {
    const d = digest(o.date ?? localDate());
    if (o.project) d.sessions = d.sessions.filter((x) => x.project === o.project);
    if (o.json) print({ v: SCHEMA_VERSION, ...d });
    else process.stdout.write(digestText(d) + "\n");
  });

// ------------------------------------------------------------------ status

program
  .command("status")
  .description("everything at a glance: what needs you, what waits on others, then what is running")
  .option("-p, --project <name>", "only this project")
  .option("--since <hours>", "look at logs touched in the last N hours", int, 6)
  .option("--offline", "do not read GitHub, show the last reading")
  .option("-w, --wide", "show runtime and ids")
  .option("--json", "JSON output")
  .action(async (o) => {
    // the update check runs beside the GitHub reading, and only for a person at a terminal
    const asking = !o.offline && !o.json && process.stdout.isTTY ? checkUpdate(VERSION).catch(() => undefined) : undefined;
    if (!o.offline) await refreshGithub();
    const snap = snapshot({ sinceHours: o.since, project: o.project });
    if (o.json) {
      print(snap);
      return;
    }
    const { cards, runs } = snap;
    const v = view({ wide: o.wide });
    const now = Date.now();
    const head = (title: string, n: number | string, ...extra: string[]) =>
      v.color ? `\x1b[1m${title}\x1b[0m  \x1b[2m${n}${extra.join("")}\x1b[0m` : `${title}  ${n}${extra.join("")}`;
    // what needs the human is worked out in one place (core/needs.ts), for the app too
    const need = needs(snap);
    const of = (kind: NeedKind) => need.filter((n) => n.kind === kind);
    const open = of("card").map((n) => n.card!);
    // a session held by a permission prompt needs the human as much as a card does
    const prompts = of("permission").map((n) => n.run!);
    const askers = of("ask").map((n) => n.run!);
    const turns = of("turn").map((n) => n.pr!);
    const reviews = of("review").map((n) => n.pr!);
    // answered, but no session gets it: no owner left and no lead in the project
    const stranded = of("stranded").flatMap((n) => n.card ?? []);
    const strandedPrs = of("stranded").flatMap((n) => n.pr ?? []);
    const todo = todos(snap);
    const left = of("left").map((n) => n.card!);
    const answered = cards.filter((c) => c.status === "answered" && !c.unrouted && !left.includes(c));
    const waiting = waitingPrs(snap);
    const ls = snap.listeners ?? [];
    const out: string[] = [];
    out.push(head("NEEDS YOU", open.length + prompts.length + turns.length || "nothing"));
    const noOne: Record<string, string> = {};
    for (const c of open) if (c.unrouted) noOne[c.id] = "no session gets the answer";
    out.push(...cardRows(open, v, now, "  ", noOne));
    out.push(...askRows(prompts, v, now, "  "));
    // an agent's pull request ready for the human's review or merge, which happens on GitHub
    out.push(...prRows(turns, v, now, "  "));
    if (askers.length) {
      out.push("", head("ASKED IN CHAT, NO CARD", askers.length, "  (read from the log)"));
      out.push(...askRows(askers, v, now, "  "));
    }
    if (reviews.length) {
      out.push("", head("REVIEWS ASKED OF YOU", reviews.length));
      out.push(...prRows(reviews, v, now, "  "));
    }
    if (snap.deploys?.length) {
      out.push("", head("DEPLOYS WAITING FOR YOU", snap.deploys.length, "  (parawatch deploy approve <run>)"));
      out.push(...deployRows(snap.deploys, v, now, "  "));
    }
    if (snap.inbox?.length) {
      out.push("", head("FROM PEOPLE ON GITHUB", snap.inbox.length, "  (parawatch news)"));
      out.push(...inboxRows(snap.inbox, v, now, "  "));
    }
    const issues = (snap.issues ?? []).filter((i) => !i.aside);
    const aside = (snap.issues ?? []).length - issues.length;
    if (issues.length) {
      out.push("", head("ISSUES ASSIGNED TO YOU", issues.length, aside ? `  (${aside} set aside)` : ""));
      out.push(...issueRows(issues, v, now, "  "));
    }
    if (todo.length) {
      out.push("", head("TO DO, NOTHING WAITS ON IT", todo.length));
      out.push(...cardRows(todo, v, now, "  "));
    }
    if (stranded.length || strandedPrs.length) {
      out.push("", head("NO SESSION GETS THESE", stranded.length + strandedPrs.length, "  (no owner left, no lead)"));
      out.push(...cardRows(stranded, v, now, "  "));
      out.push(...prRows(strandedPrs, v, now, "  "));
      const projects = [...new Set([...stranded.map((c) => c.project), ...strandedPrs.map((p) => p.project!)])];
      const dim = (t: string) => (v.color ? `\x1b[2m${t}\x1b[0m` : t);
      out.push(dim(`  pick a lead: parawatch lead ${projects.length === 1 ? projects[0] : "<project>"} <session>   or hand one on: parawatch hand <card or PR> <session>`));
    }
    if (left.length) {
      out.push("", head("LEFT BY THE AGENT", left.length, "  (answered, then no word: parawatch answer <card> again, or dismiss <card>)"));
      const recent = left.filter((c) => now - Date.parse(lastWord(c)) <= LEFT_OLD_MS);
      out.push(...cardRows(recent, v, now, "  "));
      if (recent.length < left.length) out.push(`  ${left.length - recent.length} from more than a week ago: parawatch cards`);
    }
    if (answered.length) {
      const notes: Record<string, string> = {};
      // the snapshot already marked the cards whose session has ended
      for (const c of answered) if (!listenersFor(c, ls, () => false).length) notes[c.id] = "no agent waiting";
      out.push("", head("ANSWERED, WITH THE AGENT", answered.length));
      out.push(...cardRows(answered, v, now, "  ", notes));
    }
    if (waiting.length) {
      const stuck = waiting.filter((p) => p.stalled).length;
      out.push("", head("WAITING ON OTHERS", waiting.length, stuck ? ` · ${stuck} stuck` : ""));
      out.push(...prRows(waiting, v, now, "  "));
    }
    const working = runs.filter((r) => r.state === "working" || r.state === "waiting").length;
    out.push("", head("AGENTS", runs.length ? `${working} working` : "nothing running"));
    if (runs.length) out.push(runsTree(runs, v));
    const dim = (t: string) => (v.color ? `\x1b[2m${t}\x1b[0m` : t);
    const notes: string[] = [];
    if (snap.github?.failing && snap.github.enabled && snap.github.unreachable) notes.push(`GitHub: not read since ${(snap.github.fetchedAt ?? "").replace("T", " ").slice(0, 16) || "ever"}; ${snap.github.error}. It is read again once the network answers`);
    else if (snap.github?.failing && snap.github.enabled) notes.push(`GitHub: not read since ${(snap.github.fetchedAt ?? "").replace("T", " ").slice(0, 16) || "ever"}; ${snap.github.failedBy ?? "a reader"} failed: ${snap.github.error}. Pull request news is not coming in; see parawatch doctor`);
    else if (snap.github?.error && snap.github.enabled) notes.push(`GitHub: ${snap.github.error}`);
    const skew = versionSkew(VERSION, runningDesktop()?.version);
    if (skew) notes.push(skew.text);
    const update = updateLine(await asking);
    if (update) notes.push(update);
    if (notes.length) out.push("", ...notes.map(dim));
    process.stdout.write(out.join("\n") + "\n");
  });

// ------------------------------------------------------------------ skill

program
  .command("guide [topic]")
  .description("how agents work with parawatch, for this version: the core, or a topic (cards, attachments, prs, runs, lead, machines)")
  .action((topic: string | undefined) => {
    process.stdout.write(guideText(topic));
    if (!topic) process.stdout.write(`\nTopics: ${guideTopics().join(", ")}\n`);
  });

const appCmd = program.command("app").description("the desktop app running on this machine");
appCmd
  .command("update")
  .description("have the running desktop app check for a new version, download it and restart into it; ends when the new version runs")
  .option("--timeout <seconds>", "give up following it after this long (the app goes on by itself)", int, 600)
  .action(async (o: { timeout: number }) => {
    const app = runningDesktop();
    if (!app) throw new UserError("The desktop app is not running on this machine. Open it and run this again, or update the command line alone: npm i -g parawatch@latest");
    const id = requestAppUpdate();
    const r = await waitForAppUpdate({
      id,
      from: app.version,
      status: readAppUpdateStatus,
      running: () => runningDesktop()?.version,
      sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
      now: Date.now,
      timeoutMs: o.timeout * 1000,
      onStep: (s) => process.stderr.write(`${s.step}${s.version ? ` ${s.version}` : ""}\n`),
    });
    if (!r.ok) throw new UserError(r.text);
    process.stdout.write(r.text + "\n");
  });

const skill = program.command("skill").description("the agent skill that teaches agents to use parawatch");
skill
  .command("path")
  .description("print where the skill lives")
  .action(() => {
    process.stdout.write(skillSource() + "\n");
  });
skill
  .command("install")
  .description("link the skill into Claude Code (~/.claude/skills) and Codex (~/.codex/skills)")
  .option("--runtime <name>", "only this runtime: claude-code or codex (repeatable)", collect)
  .option("--force", "replace a folder that is already there")
  .action((o) => {
    for (const r of installSkill(skillTargets(), { only: o.runtime, force: o.force })) {
      process.stdout.write(`${r.runtime.padEnd(12)} ${r.result.padEnd(15)} ${r.path}${r.note ? `  (${r.note})` : ""}\n`);
    }
  });

skill
  .command("uninstall")
  .description("remove the skill links that install made")
  .option("--runtime <name>", "only this runtime: claude-code or codex (repeatable)", collect)
  .action((o) => {
    for (const r of uninstallSkill(skillTargets(), { only: o.runtime })) {
      process.stdout.write(`${r.runtime.padEnd(12)} ${r.result.padEnd(14)} ${r.path}${r.note ? `  (${r.note})` : ""}\n`);
    }
  });

// ------------------------------------------------------------------ setup

const project = program.command("project").description("projects you work on");
project
  .command("add <name> [paths...]")
  .description("register a project and the checkouts or folders it lives in")
  .action((name: string, paths: string[]) => addProject(name, paths.length ? paths : [process.cwd()]));
project.command("remove <name>").action((name: string) => removeProject(name));
project
  .command("lang <name> [lang]")
  .description(`the language parawatch writes to the project's agents in (${LANGS.join(", ")}); without one, print it`)
  .action((name: string, lang?: string) => {
    if (lang) setProjectLang(name, lang);
    else process.stdout.write(langOf(readState(), name) + "\n");
  });
project
  .command("list")
  .option("--json", "JSON output")
  .action((o) => {
    const ps = [...readState().projects.values()];
    if (o.json) print({ v: SCHEMA_VERSION, projects: ps });
    else process.stdout.write(ps.map((p) => `${p.name}  ${p.paths.join(", ")}`).join("\n") + (ps.length ? "\n" : "No projects.\n"));
  });

program
  .command("init")
  .description("add parawatch instructions for agents to an instruction file")
  .option("-f, --file <path>", "file to write", "AGENTS.md")
  .option("-p, --project <name>", "project name to put in the examples")
  .option("--remove", "take the parawatch block out of the file instead")
  .action((o) => {
    if (o.remove) {
      process.stdout.write(removeInstructions(o.file) ? `Removed the parawatch block from ${o.file}\n` : `${o.file} has no parawatch block\n`);
      return;
    }
    const changed = writeInstructions(o.file, o.project);
    process.stdout.write(changed ? `Updated ${o.file}\n` : `${o.file} already up to date\n`);
  });

program
  .command("doctor")
  .description("how parawatch is set up here: versions, store, desktop app, skill, GitHub; paste it into bug reports")
  .option("--offline", "do not ask the npm registry for the latest version")
  .option("--json", "JSON output")
  .action(async (o) => {
    const update = o.offline ? undefined : await checkUpdate(VERSION, { force: true }).catch(() => undefined);
    const checks = await doctor({ version: VERSION, bin: binPath(), update });
    if (o.json) print({ v: SCHEMA_VERSION, version: VERSION, platform: `${process.platform}-${process.arch}`, checks });
    else process.stdout.write(`${doctorText(checks, view({}).color)}\n`);
  });

// ------------------------------------------------------------------ sharing between machines

const sync = program.command("sync").description("share cards and answers with your other machines through a synced folder");

sync
  .command("status", { isDefault: true })
  .description("how sharing is doing: this machine, the others, the sync tool")
  .option("--json", "JSON output")
  .action(async (o) => {
    const st = await syncStatus();
    if (o.json) print({ v: SCHEMA_VERSION, sync: st ?? null });
    else process.stdout.write(syncText(st, view({}).color) + "\n");
  });

sync
  .command("setup <folder>")
  .description("start writing to a shared folder; this machine's log moves there, nothing is lost")
  .option("-d, --device <name>", "this machine's name in the folder (a-z, 0-9, -); defaults to the host name")
  .option("-a, --adapter <name>", `the tool that carries the folder: ${adapterNames().join(", ")}`)
  .action((folder: string, o) => {
    const r = setupSync({ dir: folder, device: o.device, adapter: o.adapter, version: VERSION });
    const lines = [
      `This machine writes to ${r.dir} as "${r.device}" (adapter: ${r.adapter}, ${syncAdapter(r.adapter).about}).`,
      r.moved ? `Moved ${r.moved} events from this machine's log; the old file is kept at ${r.backup}.` : "",
      r.others.length ? `Other machines already here: ${r.others.join(", ")}.` : "No other machine has written here yet. Run the same command on the next one with its own --device.",
      "Older parawatch copies (before 0.3) on this machine stop writing until they are updated.",
    ];
    process.stdout.write(lines.filter(Boolean).join("\n") + "\n");
  });

sync
  .command("root [name] [folder]")
  .description("name a folder on this machine (a cloud drive, say) so paths under it open on the others; no folder removes it, no name lists them")
  .option("--not-synced", "nothing keeps this folder in step (each machine has its own checkouts, say): paths under it still map, but its files cannot be attached to cards")
  .action((name: string | undefined, folder: string | undefined, o: { notSynced?: boolean }) => {
    const list = (roots: Record<string, string>, paths: Record<string, string>) => {
      const lines = [...Object.entries(roots).map(([k, v]) => `${k}  ${v}`), ...Object.entries(paths).map(([k, v]) => `${k}  ${v}  (not synced: paths map, files stay on this machine)`)];
      return lines.length ? lines.join("\n") + "\n" : "No named folders. Name one: parawatch sync root <name> <folder>\n";
    };
    if (!name) {
      process.stdout.write(list(namedRoots(), namedPaths()));
      return;
    }
    const d = setRoot(name, folder, VERSION, { notSynced: o.notSynced });
    process.stdout.write(list(d.roots ?? {}, d.paths ?? {}));
  });

// ------------------------------------------------------------------ the machines work runs on

const machine = program.command("machine").description("the machines work runs on: how busy each is, what runs there and what waits");

function machineWatch(): MachineWatch {
  const state = readState();
  const find = sessionFinder(state, collectRuns(state, { sinceHours: 6 }));
  return new MachineWatch(() => find);
}

machine
  .command("list", { isDefault: true })
  .description("every machine with its load and its jobs")
  .option("--now", "read the ones this machine reads again first")
  .option("--json", "JSON output")
  .action(async (o) => {
    // while the app runs, it keeps the numbers fresh
    const me = deviceName();
    const mine = new Set([me, ...Object.keys(machineConfigs())]);
    const old = () => [...mine].some((n) => !machineViews()?.some((m) => m.name === n && !machineStale(m)));
    if (o.now || old()) await machineWatch().read({ force: true });
    const machines = machineViews() ?? [];
    if (o.json) print({ v: SCHEMA_VERSION, machines });
    else process.stdout.write(machinesText(machines, view({}).color) + "\n");
  });

machine
  .command("add <name>")
  .description("read another machine over SSH, with nothing to install there (macOS, Linux, Windows)")
  .requiredOption("--ssh <host>", "the host as ssh takes it; its user, port and key belong in ~/.ssh/config")
  .action(async (name: string, o: { ssh: string }) => {
    await addMachine(name, o.ssh);
    await machineWatch().read({ force: true, only: name });
    process.stdout.write(machinesText((machineViews() ?? []).filter((m) => m.name === name), view({}).color) + "\n");
  });

machine.command("remove <name>").description("stop reading a machine and forget its reports and actions").action((name: string) => removeMachine(name));

machine
  .command("report <name> <title> [command]")
  .description("a command that prints the machine's jobs as JSON (parawatch guide machines), asked once a minute")
  .option("--here", "run it on this machine, about that one, instead of on the machine itself")
  .option("--every <seconds>", "seconds between two readings (60), for a command that takes long or asks a service", int)
  .option("--remove", "stop asking")
  .action(async (name: string, title: string, command: string | undefined, o: { here?: boolean; every?: number; remove?: boolean }) => {
    if (!command && !o.remove) throw new UserError("Say the command that prints the report, as one quoted argument");
    if (o.every !== undefined && o.every < 10) throw new UserError("--every takes 10 seconds or more");
    const n = await setReport(name, title, o.remove ? undefined : { run: command!, here: o.here, every: o.every });
    await new MachineWatch().read({ force: true, only: name });
    process.stdout.write(o.remove ? `${name}: no longer asks "${title}"\n` : `${name}: "${title}" answered with ${n} job${n === 1 ? "" : "s"}\n`);
  });

machine
  .command("action <name> <label> [command]")
  .description("a button for the machine, in the app on this machine only")
  .option("--here", "run it on this machine, about that one, instead of on the machine itself")
  .option("--remove", "take the button away")
  .action((name: string, label: string, command: string | undefined, o: { here?: boolean; remove?: boolean }) => {
    if (!command && !o.remove) throw new UserError("Say the command the button runs, as one quoted argument");
    setAction(name, label, o.remove ? undefined : { run: command!, here: o.here });
  });

machine
  .command("do <name> <label>")
  .description("do what the button says")
  .action(async (name: string, label: string) => {
    const said = await doAction(name, label);
    if (said) process.stdout.write(said + "\n");
    await new MachineWatch().read({ force: true, only: name });
  });

// ------------------------------------------------------------------ the relay

const relay = program.command("relay").description("keep the shared folder in step through a parawatch relay server instead of a sync tool");

/** Point this machine's shared folder at a relay, keeping what config.json already has. */
function useRelay(folder: string, device: string | undefined, c: RelayConfig): ReturnType<typeof setupSync> {
  const r = setupSync({ dir: folder, device, adapter: "relay", version: VERSION });
  const cfg = readConfig();
  writeConfig({ ...cfg, sync: { ...(cfg.sync ?? {}), adapter: "relay", relay: c } });
  return r;
}

relay
  .command("setup <url> <folder>")
  .description("make a space on a relay and share this machine's folder through it; prints the code for your other machines")
  .option("-d, --device <name>", "this machine's name in the folder (a-z, 0-9, -); defaults to the host name")
  .option("--invite <invite>", "the relay's invite (or set PARAWATCH_RELAY_INVITE)")
  .action(async (url: string, folder: string, o) => {
    const invite = o.invite ?? process.env.PARAWATCH_RELAY_INVITE;
    if (!invite) throw new UserError("the relay needs its invite to make a space: pass --invite or set PARAWATCH_RELAY_INVITE");
    const base = url.replace(/\/+$/, "");
    const made = await RelayClient.createSpace(base, invite);
    const c: RelayConfig = { url: base, space: made.space, token: made.token, key: newKey() };
    const r = useRelay(folder, o.device, c);
    process.stdout.write(
      [
        `This machine shares ${r.dir} as "${r.device}" through ${base}.`,
        "On each of your other machines, run:",
        "",
        `  parawatch relay join <code> <folder> --device <its name>`,
        "",
        "with this code. It opens your space and its key: keep it to your own machines.",
        "",
        joinCode(c),
        "",
        "The folder is kept in step while the app runs, or while `parawatch relay run` does.",
      ].join("\n") + "\n",
    );
  });

relay
  .command("join <code> <folder>")
  .description("share this machine's folder through the relay another machine set up")
  .option("-d, --device <name>", "this machine's name in the folder (a-z, 0-9, -); defaults to the host name")
  .action(async (code: string, folder: string, o) => {
    const c = readJoinCode(code);
    await new RelayClient(c).changes(0);
    const r = useRelay(folder, o.device, c);
    process.stdout.write(`This machine shares ${r.dir} as "${r.device}" through ${c.url}. The folder is kept in step while the app runs, or while \`parawatch relay run\` does.\n`);
  });

relay
  .command("code")
  .description("print the code that lets another of your machines join (it holds the space key)")
  .action(() => {
    const c = relayConfig();
    if (!c) throw new UserError("this machine does not use a relay");
    process.stdout.write(joinCode(c) + "\n");
  });

relay
  .command("run")
  .description("keep the shared folder in step with the relay until stopped (the app does this while it runs)")
  .option("--once", "bring it up to date once and stop")
  .action(async (o) => {
    const c = relayConfig();
    const dir = sharedDir();
    if (!c || !dir) throw new UserError("this machine does not use a relay: run `parawatch relay setup` or `parawatch relay join` first");
    const unlock = takeMirrorLock();
    if (!unlock) throw new UserError("another parawatch (the app, or another `relay run`) already keeps this folder in step");
    const m = new RelayMirror({ dir, config: c, log: (l) => process.stderr.write(l + "\n") });
    try {
      if (o.once) {
        const r = await m.once();
        process.stdout.write(`brought down ${r.pulled}, sent up ${r.pushed}\n`);
        return;
      }
      const stop = () => m.stop();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      process.stderr.write(`keeping ${dir} in step with ${c.url}; stop with Ctrl-C\n`);
      await m.run();
    } finally {
      unlock();
    }
  });

relay
  .command("serve")
  .description("run a relay server (for your own server; machines reach it over HTTPS through a proxy in front)")
  .option("--port <n>", "port to listen on", "8787")
  .option("--host <host>", "address to listen on", "127.0.0.1")
  .option("--data <folder>", "where spaces are kept", "~/.parawatch-relay")
  .action((o) => {
    const invite = process.env.PARAWATCH_RELAY_INVITE;
    const data = o.data.startsWith("~") ? o.data.replace(/^~/, process.env.HOME ?? process.env.USERPROFILE ?? "") : o.data;
    const server = createRelayServer({ dataDir: data, invite, log: (l) => process.stdout.write(`${new Date().toISOString()} ${l}\n`) });
    server.listen(Number(o.port), o.host, () => {
      process.stdout.write(`relay on http://${o.host}:${o.port}, spaces in ${data}${invite ? "" : " (no PARAWATCH_RELAY_INVITE: no new spaces can be made)"}\n`);
    });
  });

program
  .command("hook <runtime>")
  .description("hook entry point; 'claude-code' reads the hook JSON on stdin")
  .option("-p, --project <name>", "project, when it cannot be told from the session")
  .option("--rewake", "as a Stop hook with asyncRewake: wait for the session's news after its turn, and wake it with exit code 2")
  .action(async (runtime: string, o) => {
    if (runtime !== "claude-code") throw new UserError(`no hook for "${runtime}"`);
    let input: PromptHookInput & { cwd?: string; transcript_path?: string } = {};
    try {
      input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
    } catch {
      input = {};
    }
    if (o.rewake) {
      if (!input.session_id) return;
      const items = await rewake(input.session_id, chatCheck(input));
      if (typeof items === "string") {
        process.stderr.write(items + "\n");
        process.exitCode = 2;
        return;
      }
      if (!items.length) return;
      const state = readState();
      const project = state.claims.find((c) => sameSession(c.session, input.session_id!))?.project;
      process.stderr.write(newsText(items, "afterTurn", state, project) + "\n");
      process.exitCode = 2;
      return;
    }
    // a permission prompt is only recorded; the hook never answers it
    if (recordPrompt(input) || input.hook_event_name === "Notification" || input.hook_event_name === "PermissionRequest") return;
    const text = hookContext(input, o.project);
    if (!text) return;
    if (input.hook_event_name) print({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: text } });
    else process.stdout.write(text + "\n");
  });

const REWAKE = "claude-stop-hook";

/**
 * The wait a Stop hook keeps for its Claude Code session between turns. It returns the session's
 * news, or the text to wake it with when it left something for the human only in chat (`chat`).
 * Nothing to wait for when the session has nothing in parawatch, has ended, or a Stop hook of an
 * earlier turn still waits for it; then only `chat` is looked at. It ends with nothing when the
 * session's Claude Code process is gone, so a hook that outlives its session does not linger. Its
 * own `parawatch wait` may run beside it: each item goes to one.
 */
async function rewake(session: string, chat: () => string | "later" | undefined): Promise<InboxItem[] | string> {
  const claude = Number(process.env.CLAUDE_PID);
  const processGone = () => {
    if (!Number.isInteger(claude) || claude <= 0) return false;
    try {
      process.kill(claude, 0);
      return false;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ESRCH";
    }
  };
  if (processGone()) return [];
  let left = chat();
  const events = readEvents();
  const gone = () => processGone() || endedSessions(readState())(session);
  const stop =
    sessionSeen(session, events) && !gone()
      ? await whenUnlocked(() => {
          if (listeners().some((l) => l.via === REWAKE && sameSession(l.session, session))) return undefined;
          const { consumer, filter } = inboxScope({}, session);
          return { consumer, filter, end: startListening({ consumer, project: filter.project, session, scope: "session", via: REWAKE }) };
        }, processGone)
      : undefined;
  if (!stop) {
    while (left === "later") {
      await new Promise((r) => setTimeout(r, CHAT_POLL_MS));
      if (processGone()) return [];
      left = chat();
    }
    return left ?? [];
  }
  const stopFresh = keepFresh();
  try {
    for (;;) {
      const items = await waitInbox(stop.consumer, stop.filter, left === "later" ? CHAT_POLL_MS : left ? 1 : 30_000);
      if (items.length) return items;
      if (left && left !== "later") return left;
      if (gone()) return [];
      if (left) left = chat();
    }
  } finally {
    stopFresh();
    stop.end();
  }
}

/** How often a Stop hook looks whether the human answered in chat. */
const CHAT_POLL_MS = 10_000;

// ------------------------------------------------------------------ examples and near misses

/**
 * Examples at the end of `--help`: agents read the help right before a command, and a whole
 * command teaches more than a list of flags. Keyed by the command's path.
 */
const EXAMPLES: Record<string, string[]> = {
  ask: [
    `parawatch ask -p game "Ship the top-box ending?" -o "Side tank=/abs/side.png" -o "Top box=/abs/top.png" -r 2 -b "The ending decides what the player sees last."`,
    `parawatch ask -p game "Switch the halo to the outline?" -o "Outline" -o "Keep it" --before /abs/now.png --after /abs/outline.png`,
    `parawatch ask -p api "Merge #88 now?" --action "gh pr merge 88 --squash" --preview /abs/pr88-notes.md`,
  ],
  try: [
    `parawatch try -p game "Does the glass read as glass?" --open /Applications/Game.app -l "the tank walls at the top right" --before /abs/before.mp4 --after /abs/after.mp4`,
    `parawatch try -p game "Three bottles after the fix" --grid 3 \\`,
    `  --attach "Candy jar=/abs/a.png" --attach "Piggy bank=/abs/b.png" --attach "Perfume=/abs/c.png"`,
  ],
  again: [
    `parawatch again c12 "The ears are gone and the pose is final" --attach "Front=/abs/front.png" --attach "Far=/abs/far.png" -o "Use it" -o "Not yet"`,
    `parawatch again c12 "Only 1.3 configs that use the old flag stop loading"   # the reply to a question: the choices stay`,
  ],
  edit: [`parawatch edit c12 --before /abs/before.png --after /abs/after.png`, `parawatch edit c12 --grid 2`],
  claim: [
    `parawatch claim -p api -t ABC-123 --title "Fix login on Safari"`,
    `parawatch claim -p game --role lead --title "Game Director"`,
    `parawatch claim --done "Merged #88; login works on staging"`,
  ],
  "run watch": [`parawatch run watch "CI for #88" -p api -- gh run watch 123 --exit-status`, `parawatch run watch "Nightly bench" -p game --heartbeat 600 -- ./bench.sh`],
  "pr link": [`parawatch pr link https://github.com/acme/api/pull/88`, `parawatch pr link #88        # inside the repository`],
  wait: [`parawatch wait               # in the background; it exits with the answer and wakes you`],
  "app update": [`parawatch app update         # nobody needs to press Restart to Update`],
};

/** Notes under the examples: what the help alone does not say. */
const NOTES: Record<string, string> = {
  ask: "A before and an after are two files (--before, --after), never one joined picture. A choice takes its own picture (-o \"Blue=/abs/blue.png\"). Every other picture gets a caption (caption=file). More: parawatch guide attachments",
  try: "A before and an after are two files (--before, --after), never one joined picture. A choice takes its own picture (-o \"Blue=/abs/blue.png\"). Every other picture gets a caption (caption=file). More: parawatch guide attachments",
  claim: "A worker a lead started needs only claim, pr link and claim --done. More: parawatch guide",
  "app update": "Run it yourself when doctor says the app is older; do not ask the human to press the button. The app restarts (about half a minute with no window) and then updates the command line.",
  run: "Prefer run watch: one call that starts, keeps alive and ends the run with the command. More: parawatch guide runs",
};

function commandPath(c: Command): string {
  const names: string[] = [];
  for (let x: Command | null = c; x && x.parent; x = x.parent) names.unshift(x.name());
  return names.join(" ");
}

function allCommands(c: Command): Command[] {
  return c.commands.flatMap((x) => [x, ...allCommands(x)]);
}

for (const c of allCommands(program)) {
  const key = commandPath(c);
  const ex = EXAMPLES[key];
  const note = NOTES[key];
  if (ex || note) c.addHelpText("after", [ex ? `\nExamples:\n${ex.map((l) => `  ${l}`).join("\n")}` : "", note ? `\n\n${note}` : ""].join("") + "\n");
}

// every command and its flags as JSON, for the test that checks the docs name only what exists
program
  .command("commands", { hidden: true })
  .action(() => {
    print(
      allCommands(program).map((c) => ({
        path: commandPath(c),
        options: c.options.flatMap((o) => [o.long, o.short].filter(Boolean)),
        sub: c.commands.length > 0,
        examples: EXAMPLES[commandPath(c)],
      })),
    );
  });

/** A first word that is no command here but is one a level down (`link` for `pr link`). */
function nearMiss(argv: string[]): string | undefined {
  const first = argv[0];
  if (!first || first.startsWith("-") || first === "help") return undefined;
  if (program.commands.some((c) => c.name() === first || c.aliases().includes(first))) return undefined;
  const found = allCommands(program).filter((c) => c.parent !== program && c.name() === first).map(commandPath);
  return found.length ? `unknown command '${first}'. Did you mean ${found.map((f) => `parawatch ${f}`).join(" or ")}?` : undefined;
}

const miss = nearMiss(process.argv.slice(2));
if (miss) {
  process.stderr.write(`parawatch: ${miss}\n`);
  process.exit(1);
}

program.parseAsync().catch((err: unknown) => {
  if (err instanceof UserError) {
    process.stderr.write(`parawatch: ${err.message}\n`);
    process.exit(1);
  }
  throw err;
});
