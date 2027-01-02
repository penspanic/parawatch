// Renders the panel in a plain browser page with fake cards and, when present, a real
// `parawatch status --json` snapshot. Answers are logged instead of sent.
import { Marked } from "marked";
import { Panel } from "../src/panel";
import { setIcon } from "../src/icons";
import { makeToast } from "../src/toast";
import { pastCards } from "../../../src/core/past.js";
import type { Backend, Card, ChatItem, ChatState, DeployView, Exchange, InboxThread, IssueView, NewsItem, Reply, Snapshot } from "../src/types";

const markdown = new Marked({ gfm: true, breaks: true });
const now = Date.now();
const at = (min: number) => new Date(now - min * 60_000).toISOString();

const swatch = (label: string, hue: number, w = 640, h = 400) =>
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="hsl(${hue},45%,35%)"/><circle cx="${w / 2}" cy="${h / 2 + 30}" r="120" fill="hsl(${hue},60%,70%)"/><text x="24" y="48" font-family="sans-serif" font-size="32" fill="white">${label}</text></svg>`,
  );

/** the human picked a lead for "tools" */
let ignoredPr = false;
let seenPr = false;
let strandedPrsLed = false;

const cards: Card[] = [
  {
    // put back by its agent after an answer in words: the second round, with what it was folded below
    id: "c40",
    kind: "decide",
    project: "game",
    task: "echo",
    title: "Which look for ECHO, the boss that copies you?",
    body: "ECHO never fights on its own; it repeats what you did three seconds ago. The look decides whether people notice.",
    options: ["Use it: I build it like this", "Not yet: say what to change"],
    recommend: 1,
    attach: ["/captures/top-box.png"],
    media: { captions: ["Without ears"] },
    from: "ECHO artist",
    session: "lead-game",
    openedAt: at(180),
    againAt: at(4),
    status: "open",
    answers: [],
    comments: [{ seq: 143, at: at(4), by: "agent", text: "The ears are gone and the planet behind it is in place, so this is how it looks in the game." }],
    rounds: [
      {
        title: "Which look for ECHO, the boss that copies you?",
        body: "Two sketches, before the planet is in.",
        options: ["Big ears: reads as a listener", "Mirror helmet: reads as a copy"],
        recommend: 1,
        attach: ["/captures/side-tank.png", "/captures/top-box.png"],
        media: { captions: ["Big ears", "Mirror helmet"], options: [1, 2] },
        at: at(180),
        answers: [{ seq: 141, at: at(120), by: "human", choice: 2, comment: "Take the ears off. Show me again once the planet is in." }],
        comments: [{ seq: 142, at: at(110), by: "agent", text: "Will do, after the planet lands tonight." }],
      },
    ],
  },
  {
    // answered in words, and its agent is at it
    id: "c41",
    kind: "decide",
    project: "app",
    title: "Which onboarding picture?",
    options: ["The desk", "The window"],
    attach: ["/captures/side-tank.png"],
    from: "App Director",
    session: "lead-app",
    openedAt: at(90),
    status: "answered",
    answers: [{ seq: 144, at: at(40), by: "human", comment: "Something between the two, brighter" }],
    comments: [{ seq: 145, at: at(25), by: "agent", text: "Drawing a brighter one; back in half an hour." }],
  },
  {
    // its agent stopped without a word
    id: "c42",
    kind: "decide",
    project: "game",
    title: "Which sound for the last marble?",
    options: ["Glass", "Wood"],
    from: "Sound pass",
    session: "s-gone",
    openedAt: at(60 * 60),
    status: "answered",
    answers: [{ seq: 146, at: at(50 * 60), by: "human", choice: 1 }],
    comments: [],
  },
  {
    // its session ended and "tools" has no lead: no session gets the answer
    id: "c20",
    kind: "try",
    project: "tools",
    title: "Try the new export on a big vault",
    from: "Export rewrite",
    session: "s-export",
    openedAt: at(300),
    status: "answered",
    ownerEnded: true,
    unrouted: true,
    answers: [{ seq: 120, at: at(60), by: "human", comment: "Took 40 seconds and froze the window once" }],
    comments: [],
  },
  {
    id: "c21",
    kind: "decide",
    project: "tools",
    title: "Drop the old CSV export?",
    options: ["Drop it", "Keep it a release longer"],
    openedAt: at(200),
    status: "open",
    unrouted: true,
    answers: [],
    comments: [],
  },
  {
    id: "c9",
    kind: "decide",
    project: "app",
    title: "Mark PR 23 as a breaking change?",
    options: ["Do it", "Don't"],
    from: "App Director",
    session: "lead-app",
    openedAt: at(40),
    status: "open",
    attach: ["/captures/flag-diff.png"],
    missing: ["/captures/flag-diff.png"],
    answers: [{ seq: 90, at: at(30), by: "human", comment: "What breaks for people on 1.3?" }],
    comments: [{ seq: 91, at: at(28), by: "agent", text: "The old --flag stops working; 1.3 configs that use it fail to load. Please choose." }],
  },
  {
    // at some widths these fit in one row only while a scroll bar takes its room
    id: "c43",
    kind: "decide",
    project: "game",
    title: "Which opening shot?",
    body: "Two openings, each four seconds, and both beside each other.\n\nThe first looks down from the giant's eyes. The second starts high over the ground and falls to it.\n\nThe one you pick is rendered to the end.",
    options: ["The giant's eyes: its body and the small one are in the first frame", "From above: the foot lands beside the small one"],
    recommend: 1,
    attach: ["/captures/shot-eyes.png", "/captures/shot-above.png", "/captures/shot-both.png"],
    media: { captions: ["The giant's eyes", "From above", "Side by side"] },
    from: "Game Director",
    session: "lead-game",
    openedAt: at(9),
    status: "open",
    answers: [],
    comments: [],
  },
  {
    id: "c4",
    kind: "decide",
    project: "game",
    task: "139",
    title: "Which ending for the shake box?",
    body: "Round 2 of the shake works. The letters appear once the marbles settle, so the ending decides what the player sees last.",
    options: ["Side tank: marbles pour in from the side", "Top box: the lid opens and they drop in", "Keep both and pick per level"],
    recommend: 2,
    attach: ["/captures/side-tank.png", "/captures/top-box.png", "/captures/ending-now.png"],
    // each ending sits beside its choice; hovering a choice lights its picture
    media: { captions: ["Side tank", "Top box", "Now"], options: [1, 2, null] },
    from: "Game Director",
    session: "lead-game",
    openedAt: at(12),
    status: "open",
    answers: [],
    comments: [],
  },
  {
    // videos to compare: two of one size and length and a longer, smaller one
    id: "c31",
    kind: "decide",
    project: "game",
    task: "990",
    title: "Keep the new spark trail?",
    body: "Compare the trail side by side or with the slider in the viewer.",
    options: ["Keep it", "Back to no trail"],
    attach: ["/captures/trail-off.mp4", "/captures/trail-on.mp4", "/captures/trail-long.mp4"],
    media: { captions: ["Trail off", "Trail on", "Trail on, long take"], options: [2, 1, null], compare: [[0, 1, 2]] },
    from: "Game Director",
    session: "lead-game",
    openedAt: at(6),
    status: "open",
    answers: [],
    comments: [],
  },
  {
    // sounds to choose from, played on the card
    id: "c32",
    kind: "decide",
    project: "game",
    task: "sound",
    title: "Which voice calls the hero?",
    body: "The notes are the same, only the voice differs. The first one is in the clip now.",
    options: ["Boxes: the old crowd calls in its own voice", "Glass: a marble rings", "Neither: write what you would like"],
    recommend: 1,
    attach: ["/captures/call-boxes.mp3", "/captures/call-glass.mp3", "/captures/a-longer-name-of-a-sound-that-was-never-given-a-caption-of-its-own.wav"],
    media: { captions: ["Boxes", "Glass", null], options: [1, 2, null] },
    from: "Game Director",
    session: "lead-game",
    openedAt: at(5),
    status: "open",
    answers: [],
    comments: [],
  },
  {
    // more choices than a phone has room for beside the text
    id: "c25",
    kind: "decide",
    project: "game",
    task: "intro",
    title: "Which cut from the game to the comic shot?",
    body: "The cut used to jump. There are six now: the board slows to a stop, the camera flies to the captain, and it goes back the same way once the name has shown.\n\nThe comic shot is a beat longer than before, about 2.6 seconds. None of them has a sound yet; it is made for the one you pick.\n\nDots are my pick: they grow out of the captain, so the two pictures read as one, and they work for a captain of any size.",
    options: [
      "Dots: black and white dots spread from the captain until they fill the screen with the comic",
      "Panels: the head and the feet slide in one after the other, then part to show the captain and the name",
      "Ribbons: ribbons with the name fly in from both sides, cover the screen and leave the comic",
      "Burst: a spiky star with a white edge pops, holds for a moment and swallows the screen",
      "Brush: thick strokes paint the screen from top to bottom",
      "Triangles: triangles cover the screen, starting at the captain",
    ],
    recommend: 1,
    attach: ["/captures/side-tank.png", "/captures/halo-now-a.png", "/captures/top-box.png", "/captures/halo-ring-a.png"],
    media: { captions: ["Dots", "Dots, upright", "Panels", "Panels, upright"], options: [1, 1, 2, 2], compare: [[0, 2], [1, 3]] },
    from: "Game Director",
    session: "lead-game",
    openedAt: at(3),
    status: "open",
    answers: [],
    comments: [],
  },
  {
    id: "c6",
    kind: "decide",
    project: "game",
    task: "981",
    title: "Switch the target halo to the outline?",
    body: "The halo used to fill the whole bottle. Flip between the three looks on each bottle; the zoom stays put in the viewer.",
    options: ["Outline", "Keep the ring removed only"],
    recommend: 1,
    attach: ["/captures/halo-now-a.png", "/captures/halo-ring-a.png", "/captures/halo-outline-a.png", "/captures/halo-now-b.png", "/captures/halo-ring-b.png", "/captures/halo-outline-b.png"],
    media: {
      captions: ["Now", "Ring removed", "Outline", "Now", "Ring removed", "Outline"],
      options: [null, 2, 1, null, 2, 1],
      compare: [[0, 1, 2], [3, 4, 5]],
      grid: 2,
    },
    from: "Game Director",
    session: "lead-game",
    openedAt: at(8),
    status: "open",
    answers: [],
    comments: [],
  },
  {
    id: "c5",
    kind: "try",
    project: "game",
    title: "Try build 139: does the glass read as glass?",
    from: "Spill Director",
    dev: "winpc",
    open: ["/Applications/Game.app", "https://example.com/builds/139", "E:\\dev\\game\\run-game.cmd"],
    // a file the PC named outside the shared folder: it stays there
    missing: ["E:\\dev\\game\\run-game.cmd"],
    away: ["E:\\dev\\game\\run-game.cmd"],
    // ?look=list numbers several points in one line, as agents often do
    look: new URLSearchParams(location.search).get("look") === "list"
      ? "1) the tank walls when it is full, at the top right. 2) the glass edge against the dark floor. 3) whether the water line wobbles after a shake."
      : "the tank walls when it is full, at the top right",
    attach: ["/captures/glass.png"],
    openedAt: at(3),
    status: "open",
    answers: [],
    comments: [{ seq: 1, at: at(2), by: "agent", text: "Build is installed on this Mac." }],
  },
  {
    id: "c10",
    kind: "block",
    project: "app",
    title: "Install the iPad simulator runtime",
    body: "Xcode → Settings → Components → iOS 26.6 Simulator. The UI tests need it.",
    openedAt: at(64),
    status: "open",
    answers: [],
    comments: [],
  },
  {
    id: "c7",
    kind: "todo",
    project: "game",
    title: "Check the GitHub bill",
    body: "Not urgent. Organisation settings > Billing.",
    from: "Game Director",
    session: "lead-game",
    since: new Date(now - 37 * 24 * 60 * 60_000).toISOString(),
    openedAt: at(15),
    status: "open",
    answers: [],
    comments: [],
  },
  {
    id: "c8",
    kind: "todo",
    project: "game",
    title: "Register the studio for game ratings",
    since: new Date(now - 38 * 24 * 60 * 60_000).toISOString(),
    openedAt: at(15),
    status: "open",
    answers: [],
    comments: [],
  },
  {
    id: "c3",
    kind: "decide",
    project: "app",
    title: "Keep the coloured keyboard in practice mode?",
    options: ["Keep", "Drop"],
    openedAt: at(90),
    status: "answered",
    answers: [{ seq: 2, at: at(20), by: "human", choice: 1, comment: "Only for the first week" }],
    comments: [],
  },
];

/** Active minutes, counted back from now, for the chart. */
const mins = (...spans: [number, number][]) => spans.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));

const GB = 1024 ** 3;
/** Every kind of machine: this one, one with a queue that is at work, a paused one, one that does not answer. */
const fakeMachines: Snapshot["machines"] = [
  {
    name: "mac",
    at: at(0),
    os: "macos",
    version: "macOS 15.2",
    cpu: { percent: 38, cores: 12, name: "Apple M3 Pro" },
    memory: { used: 29 * GB, total: 36 * GB },
    gpus: [{ name: "Apple M3 Pro", percent: 12 }],
    disks: [{ name: "/", free: 212 * GB, total: 926 * GB }],
  },
  {
    name: "winpc",
    at: at(0),
    os: "windows",
    version: "Windows 11 Pro",
    cpu: { percent: 71, cores: 24, name: "Core i9-13900" },
    memory: { used: 41 * GB, total: 64 * GB },
    gpus: [{ name: "RTX 4070", percent: 97, memory: { used: 9.4 * GB, total: 12 * GB }, celsius: 71 }],
    disks: [{ name: "C:", free: 318 * GB, total: 931 * GB }, { name: "D:", free: 96 * GB, total: 1863 * GB }],
    reports: [
      {
        name: "Render queue",
        at: at(0),
        state: "on",
        jobs: [
          { id: "q7", title: "Trailer, shots 4 to 9", state: "working", with: "Blender", session: { id: "5b0c1d2e-0000-4000-8000-000000000001", name: "Trailer cut" }, progress: 0.62, startedAt: at(47), eta: at(-29), note: "frame 372 of 600" },
          { id: "q8", title: "Loading screen stills", state: "waiting", with: "Blender", session: { id: "5b0c1d2e-0000-4000-8000-000000000002", name: "Art lead" }, queuedAt: at(22), why: "Waits for the graphics card: Trailer, shots 4 to 9 has it" },
          { id: "q9", title: "Website turntable", state: "waiting", with: "Blender", who: "Website", queuedAt: at(9), why: "Second in line" },
          { id: "q6", title: "Key art at 4K", state: "done", with: "Blender", session: { id: "5b0c1d2e-0000-4000-8000-000000000002", name: "Art lead" }, startedAt: at(96), endedAt: at(49) },
          { id: "q5", title: "Trailer, shots 1 to 3", state: "failed", with: "Blender", session: { id: "5b0c1d2e-0000-4000-8000-000000000001", name: "Trailer cut" }, startedAt: at(150), endedAt: at(131), why: "Out of graphics memory at frame 88" },
          { id: "q4", title: "Trailer draft", state: "done", with: "Blender", session: { id: "5b0c1d2e-0000-4000-8000-000000000001", name: "Trailer cut" }, startedAt: at(260), endedAt: at(205) },
          { id: "q3", title: "Logo sting", state: "stopped", with: "Blender", session: { id: "5b0c1d2e-0000-4000-8000-000000000001", name: "Trailer cut" }, startedAt: at(300), endedAt: at(290) },
        ],
      },
      {
        name: "CI runners",
        at: at(1),
        state: "on",
        jobs: [
          { title: "game#431 EditMode tests", state: "working", with: "runner unity-1", session: { id: "r1", name: "Login fix" }, startedAt: at(6), url: "https://github.com/acme/game/actions/runs/1" },
          { title: "game#433 EditMode tests", state: "waiting", session: { id: "5b0c1d2e-0000-4000-8000-000000000003", name: "Level streaming: chunks load ahead of the player" }, queuedAt: at(3), why: "Every runner with the label unity is busy" },
        ],
      },
    ],
    actions: ["Pause", "Resume"],
  },
  {
    name: "bake-box",
    at: at(0),
    by: "mac",
    os: "linux",
    version: "Ubuntu 24.04.1 LTS",
    cpu: { percent: 2, cores: 64, name: "AMD EPYC 7R13" },
    memory: { used: 6 * GB, total: 247 * GB },
    gpus: [0, 1].map(() => ({ name: "A10G", percent: 0, memory: { used: 0.3 * GB, total: 24 * GB }, celsius: 31 })),
    disks: [{ name: "/", free: 12 * GB, total: 200 * GB }],
    reports: [{ name: "Bakes", at: at(0), state: "paused", note: "the level artist has it until six", jobs: [{ title: "Lightmaps, harbour", state: "waiting", who: "Level team", queuedAt: at(84), why: "Paused" }] }],
  },
  {
    name: "old-laptop",
    at: at(190),
    by: "mac",
    os: "linux",
    version: "Debian GNU/Linux 12 (bookworm)",
    error: "ssh: connect to host old-laptop port 22: Operation timed out",
    errorAt: at(188),
    cpu: { percent: 7, cores: 4 },
    memory: { used: 3 * GB, total: 8 * GB },
    disks: [{ name: "/", free: 40 * GB, total: 117 * GB }],
  },
];

const fakeRuns: Snapshot["runs"] = [
  { id: "lead-game", runtime: "claude-code", kind: "session", title: "Shake round 2 and the glass", name: "Game Director", work: "Shake round 2 and the glass", project: "game", role: "lead", model: "claude-opus-5-5", effort: "high", options: ["bypasses permissions"], state: "working", lastActivity: at(0.1), action: "Bash: Wait for answers", activity: mins([0, 3], [10, 16], [30, 41], [95, 150], [260, 400], [900, 1010]) },
  { id: "s139", runtime: "claude-code", kind: "subagent", parent: "lead-game", title: "139 shake round 2", project: "game", model: "claude-sonnet-5-5", effort: "medium", state: "working", lastActivity: at(0.7), action: "Bash: Run the shake test scene", activity: mins([0, 9]) },
  { id: "x1", runtime: "codex", kind: "exec", parent: "lead-game", title: "Generate only the TODO icons", project: "game", model: "gpt-6.1-sol", effort: "xhigh", options: ["full access", "never asks"], state: "working", lastActivity: at(1), action: "exec: swift test", activity: mins([1, 5]) },
  { id: "s137", runtime: "claude-code", kind: "subagent", parent: "lead-game", title: "137 glass tank", project: "game", state: "done", lastActivity: at(8), action: "The tank fills to 60% width and 40% height.", activity: mins([8, 22]) },
  { id: "s136", runtime: "claude-code", kind: "subagent", parent: "lead-game", title: "136 cup", project: "game", state: "done", lastActivity: at(31) },
  { id: "lead-app", runtime: "claude-code", kind: "session", title: "App Director", project: "app", role: "lead", state: "idle", lastActivity: at(25), action: "**PR101** passed native tests. Waiting for the runtime install before the UI run.", activity: mins([25, 33], [48, 52], [140, 230], [600, 700]), asks: { text: "Merge PR101 now, or wait for the UI run?", via: "wrap_up", at: at(25) } },
  { id: "r1", runtime: "declared", kind: "declared", title: "PR101 CI, UI tests", project: "app", state: "working", lastActivity: at(6), activity: mins([6, 24]) },
  { id: "s-settings", runtime: "claude-code", kind: "session", title: "Settings screen", project: "app", state: "idle", lastActivity: at(90), activity: mins([90, 110]) },
  { id: "s-release", runtime: "claude-code", kind: "session", title: "Release notes 1.4", project: "app", state: "idle", lastActivity: at(50), activity: mins([50, 58]) },
  { id: "old", runtime: "claude-code", kind: "session", title: "A session in some notes folder", state: "stalled", lastActivity: at(45), action: "Bash: long benchmark · or a permission prompt is open", activity: mins([45, 57]) },
  { id: "s-docs", runtime: "claude-code", kind: "session", title: "Docs cleanup", project: "tools", state: "idle", lastActivity: at(18), activity: mins([18, 30]) },
  { id: "s-ticket", runtime: "claude-code", kind: "session", title: "Ticket 2207", project: "app", state: "idle", lastActivity: at(14), action: "Bash: Move the ticket to review", pendingTool: true, asks: { text: "approve a tool call: Bash: Move the ticket to review", via: "permission", blocked: true, at: at(13) }, activity: mins([14, 20]) },
];

const talk = (session: string, project: string | undefined, min: number, said: string, answer?: string, over: Partial<Exchange> = {}): Exchange => ({
  id: `${session}@${at(min)}`, session, runtime: "claude-code", at: at(min), said, project, answer, answeredAt: answer && at(min - 3), from: "Docs cleanup", ...over,
});
const fakeTalks: Exchange[] = [
  talk("lead-game", "game", 2, "And make the glass break a little later"),
  talk("s-docs", "tools", 22, "Why does the export take 40 seconds on a big vault?", "**It reads every file twice.** Once for the index and once for the export.\n\n- The index pass takes 18 seconds and could be skipped\n- The rest is the disk\n\nI can keep the index from the last run; then it takes about 20. See [export.ts:41](src/export.ts:41) and [the profile](https://example.com/profile)."),
  talk("s-release", "app", 58, "Write the notes for 1.4, short, and leave the settings screen out because it is not in this one. " + "Start with what people notice first: the new export and the faster start. ".repeat(5), "The notes are written: five lines, the export first.", { from: "Release notes 1.4", later: { n: 3, at: at(12), text: "The notes are on the draft release now, and **both downloads** passed the check.\n\nNothing left to do here." } }),
  talk("s-pc", "site", 130, "Is the preview up?", "Yes, at [preview.example.com](https://preview.example.com).", { from: "Site preview", device: "pc", read: true }),
  talk("old", undefined, 200, "Stop, that is the wrong folder", undefined, { from: "A session in some notes folder", stopped: true }),
  talk("lead-app", "app", 60 * 26, "ok", "Merged, and the build is running.", { from: "App Director", read: true }),
];

const media: Record<string, string> = {
  "/captures/ending-now.png": swatch("Now", 30),
  "/captures/shot-eyes.png": swatch("Eyes", 100, 360, 640),
  "/captures/shot-above.png": swatch("Above", 140, 360, 640),
  "/captures/shot-both.png": swatch("Both", 180, 728, 640),
  "/captures/side-tank.png": swatch("Side tank", 200),
  "/captures/top-box.png": swatch("Top box", 30),
  "/captures/glass.png": swatch("Glass, full", 170),
  "/captures/halo-now-a.png": swatch("Candy jar", 50),
  "/captures/halo-ring-a.png": swatch("Candy jar", 80),
  "/captures/halo-outline-a.png": swatch("Candy jar", 110),
  "/captures/halo-now-b.png": swatch("Piggy bank", 300),
  "/captures/halo-ring-b.png": swatch("Piggy bank", 330),
  "/captures/halo-outline-b.png": swatch("Piggy bank", 0),
  // made by build.mjs with ffmpeg
  "/captures/trail-off.mp4": "media/trail-off.mp4",
  "/captures/trail-on.mp4": "media/trail-on.mp4",
  "/captures/trail-long.mp4": "media/trail-long.mp4",
  "/captures/call-boxes.mp3": "media/call-boxes.mp3",
  "/captures/call-glass.mp3": "media/call-glass.mp3",
  "/captures/a-longer-name-of-a-sound-that-was-never-given-a-caption-of-its-own.wav": "media/long.wav",
};

const toast = makeToast(document.getElementById("toast")!);
const log = (msg: string) => {
  const box = document.getElementById("log")!;
  const line = document.createElement("div");
  line.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  box.prepend(line);
};

async function load(): Promise<Snapshot> {
  let real: Snapshot | undefined;
  try {
    const res = await fetch("snapshot.json");
    if (res.ok) real = (await res.json()) as Snapshot;
  } catch {
    // no real snapshot next to the page
  }
  const useReal = new URLSearchParams(location.search).has("real") && real;
  return {
    v: 1,
    generatedAt: new Date().toISOString(),
    projects: real?.projects ?? [],
    cards: useReal ? real!.cards : cards.filter((c) => c.status !== "closed" || c.dismissed),
    runs: useReal ? real!.runs : fakeRuns,
    exchanges: useReal ? real!.exchanges : fakeTalks,
    repos: useReal ? real!.repos : ["github.com/example/tools"],
    prs: useReal
      ? real!.prs
      : [
          {
            key: "github.com/example/tools#5",
            url: "https://github.com/example/tools/pull/5",
            repo: "example/tools",
            number: 5,
            title: "Faster export",
            state: "open",
            draft: false,
            waitingOn: "CI failed",
            since: at(70),
            stalled: false,
            reviewRequested: false,
            mine: true,
            project: "tools",
            session: "s-export",
            sessionTitle: "Export rewrite",
            ...(strandedPrsLed ? { lead: "s-docs" } : { unrouted: true }),
          },
          {
            key: "github.com/example/game#104",
            url: "https://github.com/example/game/pull/104",
            repo: "example/game",
            number: 104,
            title: "Wreck interior lighting",
            state: "open",
            draft: false,
            waitingOn: "merge",
            since: at(95),
            stalled: false,
            reviewRequested: false,
            mine: true,
            project: "game",
            session: "lead-game",
            sessionTitle: "Game Director",
            ...(ignoredPr ? { ignored: true } : { yourTurn: "merge" as const, seen: seenPr || undefined }),
          },
          {
            key: "github.com/example/game#101",
            url: "https://github.com/example/game/pull/101",
            repo: "example/game",
            number: 101,
            title: "Shake test scene",
            state: "open",
            draft: false,
            waitingOn: "CI",
            since: at(12),
            stalled: false,
            reviewRequested: false,
            mine: true,
            project: "game",
            session: "lead-game",
            sessionTitle: "Game Director",
          },
          {
            key: "github.com/example/app#22",
            url: "https://github.com/example/app/pull/22",
            repo: "example/app",
            number: 22,
            title: "Settings screen",
            state: "open",
            draft: false,
            waitingOn: "review",
            who: ["mina"],
            since: at(26 * 60),
            stalled: true,
            reviewRequested: false,
            mine: true,
            project: "app",
            session: "s-settings",
            sessionTitle: "Settings screen",
          },
          {
            key: "github.com/example/app#23",
            url: "https://github.com/example/app/pull/23",
            repo: "example/app",
            number: 23,
            title: "Settings icons",
            state: "open",
            draft: false,
            waitingOn: "CI failed",
            since: at(30),
            stalled: false,
            reviewRequested: false,
            mine: true,
            project: "app",
            session: "s-settings",
            sessionTitle: "Settings screen",
          },
          {
            key: "github.com/example/app#21",
            url: "https://github.com/example/app/pull/21",
            repo: "example/app",
            number: 21,
            title: "Release notes 1.4",
            state: "open",
            draft: false,
            waitingOn: "merge held",
            since: at(12 * 60),
            stalled: true,
            reviewRequested: false,
            mine: true,
            project: "app",
            session: "s-release",
            sessionTitle: "Release notes 1.4",
          },
          {
            key: "github.com/example/site#57",
            url: "https://github.com/example/site/pull/57",
            repo: "example/site",
            number: 57,
            title: "Pricing page copy",
            state: "open",
            draft: false,
            waitingOn: "review",
            since: at(40),
            stalled: false,
            reviewRequested: true,
            mine: false,
          },
        ],
    issues: useReal ? real!.issues : fakeIssues,
    inbox: useReal ? real!.inbox : fakeInbox,
    deploys: useReal ? real!.deploys : fakeDeploys,
    news: useReal ? real!.news : fakeNews,
    // ?github=failing shows the banner for a reader that cannot run gh
    github: useReal
      ? real!.github
      : new URLSearchParams(location.search).get("github") === "failing"
        ? { enabled: true, failing: true, fetchedAt: at(70), failedAt: at(1), failedBy: "the desktop app", error: "gh not found on this process's PATH or in the usual places (set github.cli in config.json)" }
        : undefined,
    listeners: useReal ? real!.listeners : undefined,
    devices: useReal ? real!.devices : { me: "mac", others: ["winpc"] },
    machines: useReal ? real!.machines : fakeMachines,
  };
}

/** A deployment waiting for the human's approval. */
const fakeDeploys: DeployView[] = [
  { key: "github.com/example/app/actions/runs/4450", url: "https://github.com/example/app/actions/runs/4450", repo: "example/app", run: 4450, workflow: "Deploy", title: "Release 1.4.0", environments: ["production"], startedBy: "you", since: at(25), project: "app" },
];

/** Issues assigned to the human; one set aside. */
const fakeInbox: InboxThread[] = [
  { key: "github.com:1001", host: "github.com", id: "1001", repo: "kim/scuba", kind: "issue", number: 21, item: "github.com/kim/scuba#21", title: "Wreck interior, second floor", reason: "mention", by: "kim", url: "https://github.com/kim/scuba/issues/21", at: new Date(Date.now() - 50 * 60_000).toISOString(), project: "scuba" },
  { key: "github.com:1002", host: "github.com", id: "1002", repo: "acme/api", kind: "pr", number: 91, item: "github.com/acme/api#91", title: "Rate limit the login endpoint", reason: "author", by: "alice", url: "https://github.com/acme/api/pull/91", at: new Date(Date.now() - 3 * 3_600_000).toISOString() },
];
const newsAt = (min: number, n: number, title: string, change: NewsItem["change"], extra: Partial<NewsItem> = {}): NewsItem => ({
  at: new Date(Date.now() - min * 60_000).toISOString(),
  kind: "pr",
  key: `github.com/acme/api#${n}`,
  url: `https://github.com/acme/api/pull/${n}`,
  repo: "acme/api",
  number: n,
  title,
  change,
  ...extra,
});
const fakeNews: NewsItem[] = [
  newsAt(4, 88, "Fix login redirect", "merged", { session: "r1", sessionTitle: "Login fix" }),
  newsAt(16, 90, "Cache warmup on deploy", "ci_failed", { session: "r2", sessionTitle: "Deploy speed" }),
  newsAt(35, 88, "Fix login redirect", "approved", { by: "alice", session: "r1", sessionTitle: "Login fix" }),
  newsAt(80, 91, "Rate limit the login endpoint", "changes_requested", { by: "alice" }),
  { ...newsAt(140, 21, "Wreck interior, second floor", "assigned", { by: "kim" }), kind: "issue", key: "github.com/kim/scuba#21", repo: "kim/scuba", url: "https://github.com/kim/scuba/issues/21" },
];

const fakeIssues: IssueView[] = [
  { key: "github.com/mina/diving#21", url: "https://github.com/mina/diving/issues/21", repo: "mina/diving", number: 21, title: "Wreck interior: two decks of modules", assignedBy: "mina", assignedAt: at(60 * 72), lastOther: { by: "mina", at: at(60 * 70) }, project: "diving", aside: false },
  { key: "github.com/mina/diving#22", url: "https://github.com/mina/diving/issues/22", repo: "mina/diving", number: 22, title: "Fan worm folds when the diver comes close", assignedBy: "mina", assignedAt: at(60 * 71), project: "diving", aside: false },
  { key: "github.com/mina/diving#18", url: "https://github.com/mina/diving/issues/18", repo: "mina/diving", number: 18, title: "Rusty hull modules", assignedBy: "mina", assignedAt: at(60 * 96), project: "diving", aside: true },
];

/** A Codex conversation for the chat pane; a message sent here gets a canned answer. */
const chatItems: ChatItem[] = [
  { kind: "user", id: "u1", text: "Generate only the TODO icons in Assets/Icons. Keep the 24px grid and the stroke width of the existing set.", at: at(9) },
  { kind: "agent", id: "a1", text: "I'll list the icons marked TODO first, then draw them to match the existing set.", commentary: true, at: at(9) },
  { kind: "command", id: "c1", command: "rg -l TODO Assets/Icons", output: "Assets/Icons/bell.svg\nAssets/Icons/map.svg\nAssets/Icons/shield.svg", exit: 0, status: "completed", at: at(8) },
  { kind: "command", id: "c2", command: "cat Assets/Icons/README.md", output: "24px grid, 2px stroke, round caps.", exit: 0, status: "completed", at: at(8) },
  { kind: "command", id: "c3", command: "swift test --filter IconTests", output: "error: no such module 'IconKit'", exit: 1, status: "failed", at: at(7) },
  { kind: "image", id: "i1", path: "/Users/me/game/Assets/Icons/preview.png", at: at(6) },
  {
    kind: "files",
    id: "f1",
    files: [
      { path: "/Users/me/game/Assets/Icons/bell.svg", change: "update", diff: "@@ -1,3 +1,3 @@\n-<!-- TODO -->\n+<path d=\"M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9\"/>" },
      { path: "/Users/me/game/Assets/Icons/map.svg", change: "add", diff: "@@ -0,0 +1,2 @@\n+<svg viewBox=\"0 0 24 24\">\n+</svg>" },
    ],
    at: at(5),
  },
  { kind: "agent", id: "a2", text: "Done: **bell**, **map** and **shield** are drawn on the 24px grid.\n\n- `swift test` fails before my change too (`IconKit` is missing), so I did not run the icon tests.\n- Preview: `Assets/Icons/preview.png`.", at: at(4) },
];
let chatSending = false;
let chatListener: ((run: string, s: ChatState) => void) | undefined;
const chatState = (): ChatState => ({
  view: {
    id: "019a-x1",
    file: "/Users/me/.codex/sessions/rollout-x1.jsonl",
    origin: "exec",
    title: chatItems[0]!.kind === "user" ? (chatItems[0] as { text: string }).text.slice(0, 80) : "x1",
    settings: { cwd: "/Users/me/game", model: "gpt-6.1-sol", effort: "low", sandbox: "workspace-write", network: false, roots: [], approval: "never" },
    working: false,
    items: [...chatItems],
    earlier: 0,
  },
  sending: chatSending,
  ...(chatSending ? { live: "Running rg -n stroke Assets/Icons" } : {}),
});
const chat: NonNullable<Backend["chat"]> = {
  open: async (run) => {
    log(`chat open ${run}`);
    return chatState();
  },
  close: (run) => log(`chat close ${run}`),
  send: async (run, text) => {
    log(`chat send ${run}: ${text}`);
    chatItems.push({ kind: "user", id: `u${chatItems.length}`, text, at: new Date().toISOString() });
    chatSending = true;
    chatListener?.(run, chatState());
    setTimeout(() => {
      chatSending = false;
      chatItems.push({ kind: "agent", id: `a${chatItems.length}`, text: `Got it: ${text}`, at: new Date().toISOString() });
      chatListener?.(run, chatState());
    }, 1500);
  },
  stop: async (run) => log(`chat stop ${run}`),
  onUpdate: (fn) => {
    chatListener = fn;
    return () => (chatListener = undefined);
  },
};

/** Months of closed cards, to scroll and search through. */
const pastOnes: Card[] = Array.from({ length: 640 }, (_, i) => {
  const at = new Date(Date.now() - (i * 3.7 + 20) * 3_600_000).toISOString();
  const [title, options, comment] = [
    ["Which ending for the shake box?", ["Top box: it falls in", "Side box"], "Fill it to the rim"],
    ["Merge the login fix?", ["Merge", "Wait"], undefined],
    ["Is the outline too thick on a phone?", undefined, "A bit. Take a third off and try it in the dark scene too, where it glows more than it should"],
    ["간판 글자를 이 크기로 할까요?", ["지금 크기", "한 단계 크게"], "간판만 크게"],
    ["Rename the export command?", ["export", "save-as"], undefined],
  ][i % 5] as [string, string[] | undefined, string | undefined];
  return {
    id: `p${640 - i}`, kind: "decide", project: ["game", "app", "game", "site", "tools"][i % 5]!, title, options, body: "What changed, and what happens with each choice.", from: "Game Director",
    openedAt: at, closedAt: at, status: "closed", comments: [], dismissed: i % 11 === 10 || undefined, closeNote: i % 3 ? "Done and merged" : undefined,
    answers: i % 11 === 10 ? [] : [{ seq: 1, at, by: "human", choice: options ? (i % 2) + 1 : undefined, comment }],
  };
});

const backend: Backend = {
  snapshot: load,
  past: async (q) => pastCards([...cards, ...pastOnes], q),
  async answer(card: string, reply: Reply) {
    log(`answer ${card} ${JSON.stringify(reply)}`);
    const c = cards.find((x) => x.id === card);
    if (c) {
      c.status = "answered";
      c.answers.push({ seq: 99, at: new Date().toISOString(), by: "human", ...reply });
    }
  },
  goto: async (t, about) => {
    log(`goto ${t}${about ? ` with "${about}"` : ""}`);
    return "Opened";
  },
  dismiss: async (card) => {
    log(`dismiss ${card}`);
    const c = cards.find((x) => x.id === card);
    if (c) Object.assign(c, { status: "closed", closedAt: new Date().toISOString(), dismissed: true });
  },
  lead: async (project, session) => {
    log(`lead ${project} ${session}`);
    for (const c of cards) if (c.project === project && c.unrouted) Object.assign(c, { unrouted: undefined, lead: session });
    const r = fakeRuns.find((x) => x.id === session);
    if (r) r.role = "lead";
    strandedPrsLed = true;
  },
  prsSeen: async (keys) => {
    log(`seen ${keys.join(" ")}`);
    seenPr = true;
  },
  exchangeReply: async (id, r) => {
    log(`wrote about ${id}: ${r.text ?? ""}`);
    const x = fakeTalks.find((y) => y.id === id)!;
    const now = new Date().toISOString();
    fakeTalks.unshift({ id: `${x.session}@${now}`, session: x.session, runtime: x.runtime, at: now, said: r.text ?? "(a picture)", to: id, waiting: true, project: x.project, from: x.from });
    x.read = true;
    return `${x.session}@${now}`;
  },
  exchangesRead: async (ids) => {
    log(`answers read ${ids.join(" ")}`);
    for (const x of fakeTalks) if (ids.includes(x.id)) x.read = true;
  },
  ignorePr: async (key, ignore) => {
    log(`${ignore ? "ignore" : "unignore"} ${key}`);
    ignoredPr = ignore;
  },
  issueAside: async (key, aside) => {
    log(`${aside ? "aside" : "back"} ${key}`);
    const i = fakeIssues.find((x) => x.key === key);
    if (i) i.aside = aside;
  },
  deployDecide: async (key, decision) => {
    log(`${decision} ${key}`);
    await new Promise((r) => setTimeout(r, 800));
    const i = fakeDeploys.findIndex((d) => d.key === key);
    if (i >= 0) fakeDeploys.splice(i, 1);
  },
  inboxDone: async (key) => {
    log(`read ${key}`);
    const i = fakeInbox.findIndex((t) => t.key === key);
    if (i >= 0) fakeInbox.splice(i, 1);
  },
  machineDo: async (machine, label) => {
    log(`${label} on ${machine}`);
    await new Promise((r) => setTimeout(r, 900));
    return `${machine}: ${label.toLowerCase()} done`;
  },
  hideRun: async (id) => {
    log(`hide ${id}`);
    const i = fakeRuns.findIndex((r) => r.id === id);
    if (i >= 0) fakeRuns.splice(i, 1);
  },
  open: (t) => log(`open ${t}`),
  chat,
  mediaUrl: async (f) => media[f],
  // no system menu here: a right click copies at once, and what was copied is kept to look at
  targetMenu: (t, copy) => {
    log(`menu ${t}${copy ? ` with ${copy.label}` : ""}`);
    copy?.run();
  },
  copyImage: async (png) => {
    log(`copied ${png.byteLength} bytes`);
    (window as unknown as { copied: string }).copied = btoa(new Uint8Array(png).reduce((s, b) => s + String.fromCharCode(b), ""));
  },
  saveAttachment: async (_d, ext) => `/tmp/pasted.${ext}`,
  droppedPath: (f) => `/Users/me/Desktop/${f.name}`,
  // site icons as data URLs in harness/icons.json, when that file is there ({ "https://claude.ai/": "data:..." })
  siteIcon: async (site) => {
    try {
      return ((await (await fetch("icons.json")).json()) as Record<string, string>)[site];
    } catch {
      return undefined;
    }
  },
};

const root = document.getElementById("panel")!;
const panel = new Panel(root, backend, {
  // the desktop app's settings, so the harness shows Markdown as the app does
  renderMarkdown: (md, el) => {
    el.innerHTML = markdown.parse(md, { async: false }) as string;
  },
  icon: setIcon,
  notice: (m, copy) => {
    log(`notice: ${m}`);
    toast(m, copy);
  },
  refresh: () => void load().then((s) => panel.update(s)),
});
// ?titles=name or ?titles=work shows one of a session's name and its work instead of both
const titles = new URLSearchParams(location.search).get("titles");
if (titles === "name" || titles === "work") panel.setRunTitles(titles);
void load().then((s) => panel.update(s));
// for poking at the panel from the console
(window as unknown as { panel: Panel }).panel = panel;
