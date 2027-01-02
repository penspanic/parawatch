// Shapes shared with the CLI come straight from its source; the rest is the panel's own.
import type { Card, Snapshot } from "../../../src/core/types.js";
import type { ChatState } from "../../../src/core/chatTypes.js";
import type { PastCards, PastQuery } from "../../../src/core/past.js";

export type { ChatItem, ChatSettings, ChatState, ChatView } from "../../../src/core/chatTypes.js";
export type { Answer, Card, CardKind, CardRound, Comment, DeployView, Exchange, InboxThread, IssueView, Listener, Machine, MachineJob, MachineReport, NewsItem, PrView, Project, Run, RunState, Snapshot } from "../../../src/core/types.js";

export type { PastCards, PastQuery } from "../../../src/core/past.js";

/** One line of `parawatch watch`. */
export interface PwEvent {
  v: number;
  seq: number;
  ts: string;
  type: string;
  card?: Card | string;
  [k: string]: unknown;
}

export interface Reply {
  choice?: number;
  comment?: string;
  attach?: string[];
}

/** Everything the panel needs from the outside world. The plugin uses the CLI; the harness fakes it. */
export interface Backend {
  snapshot(): Promise<Snapshot>;
  /** Look closed cards up, as far back as they go. Hosts without it show only today's. */
  past?(q: PastQuery): Promise<PastCards>;
  answer(card: string, reply: Reply): Promise<void>;
  /**
   * Open the agent session behind a card (or a session id); resolves to what happened. `about` is
   * put on the clipboard for the human to paste there.
   */
  goto(target: string, about?: string): Promise<string>;
  /** Close a card without answering it; the agent that asked is told. */
  dismiss(card: string): Promise<void>;
  /** Make a session the project's lead: it is handed what no session got, and gets such things from then on. */
  lead?(project: string, session: string): Promise<void>;
  /** Do what a machine's button says; resolves to what the command printed. Hosts without it show no buttons. */
  machineDo?(machine: string, label: string): Promise<string>;
  /** Hide a run until it does something new. */
  hideRun(id: string): Promise<void>;
  /** Set an issue assigned to the human aside until someone else comments, or bring it back. Hosts without it show no button. */
  issueAside?(key: string, aside: boolean): Promise<void>;
  /** Say a pull request on the human's turn is not theirs (someone else reviews or merges it), or take that back. Hosts without it show no button. */
  ignorePr?(key: string, ignore: boolean): Promise<void>;
  /** The human saw these pull requests on their turn: they stop being marked new and counted in the badge. Hosts without it never mark them seen. */
  prsSeen?(keys: string[]): Promise<void>;
  /** Write to the session of an exchange, about it. Resolves to the id of the exchange the words begin. */
  exchangeReply?(id: string, reply: { text?: string; attach?: string[] }): Promise<string>;
  /** The human read these answers of sessions (`Exchange.id`). Hosts without it never mark them read. */
  exchangesRead?(ids: string[]): Promise<void>;
  /** Mark a GitHub notification read, on GitHub too. Hosts without it show no button. */
  inboxDone?(key: string): Promise<void>;
  /** Approve or reject a deployment waiting for the human. Hosts without it show only the link. */
  deployDecide?(key: string, decision: "approved" | "rejected"): Promise<void>;
  /** Open a file, app or URL with the system. */
  open(target: string): void;
  /** A URL the panel can put in <img>, <video> or <audio> for a file outside the vault. */
  mediaUrl(file: string): Promise<string | undefined>;
  /** Save pasted image data and return its path. */
  saveAttachment(data: ArrayBuffer, ext: string): Promise<string>;
  /** Path of a file dropped from Finder, if the platform exposes it. */
  droppedPath(file: File): string | undefined;
  /** Copy a dropped file where every machine can open it and return the copy's path. Hosts without it attach the original. */
  keepDropped?(file: string): Promise<string>;
  /** The system's menu for a file, app or URL the card carries (open, show in Finder, copy path). */
  targetMenu?(target: string, copy?: { label: string; run: () => void }): void;
  /** Put a PNG on the clipboard. Hosts without it do not offer to copy pictures. */
  copyImage?(png: ArrayBuffer): Promise<void>;
  /** The site's own icon (its favicon) as a URL the panel can put in <img>, if the host fetches them. */
  siteIcon?(site: string): Promise<string | undefined>;
  /** Codex conversations: read one and send it messages. Hosts that cannot run codex leave it out. */
  chat?: ChatBackend;
}

export interface ChatBackend {
  /** Start watching a Codex run's log; resolves to the conversation as it is now. */
  open(run: string): Promise<ChatState>;
  close(run: string): void;
  /** Send a message to the session; what Codex does arrives through onUpdate. */
  send(run: string, text: string): Promise<void>;
  /** Interrupt the message being answered. */
  stop(run: string): Promise<void>;
  onUpdate(fn: (run: string, state: ChatState) => void): () => void;
}
