// The only bridge between the page and the app: a small, typed API on window.parawatch.
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { AboutInfo, Prefs, UpdateState } from "./prefs";
import type { ChatState } from "../../../src/core/codexChat.js";

type Listener<T> = (value: T) => void;

function on<T>(channel: string, fn: Listener<T>): () => void {
  const handler = (_e: unknown, value: T) => fn(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api = {
  snapshot: () => ipcRenderer.invoke("pw:snapshot"),
  past: (q: unknown) => ipcRenderer.invoke("pw:past", q),
  refresh: () => ipcRenderer.invoke("pw:refresh"),
  reload: () => ipcRenderer.invoke("pw:reload") as Promise<void>,
  platform: process.platform,
  prefs: () => ipcRenderer.invoke("pw:prefs") as Promise<Prefs>,
  setPref: <K extends keyof Prefs>(key: K, value: Prefs[K]) => ipcRenderer.invoke("pw:set-pref", key, value) as Promise<void>,
  onPrefs: (fn: Listener<Prefs>) => on("pw:prefs", fn),
  onOpenSettings: (fn: Listener<void>) => on("pw:open-settings", fn),
  about: () => ipcRenderer.invoke("pw:about") as Promise<AboutInfo>,
  onAbout: (fn: Listener<AboutInfo>) => on("pw:about", fn),
  updateCli: () => ipcRenderer.invoke("pw:update-cli") as Promise<AboutInfo>,
  updateState: () => ipcRenderer.invoke("pw:update-state") as Promise<UpdateState>,
  checkUpdates: () => ipcRenderer.invoke("pw:check-updates") as Promise<UpdateState>,
  installUpdate: () => ipcRenderer.invoke("pw:install-update") as Promise<void>,
  openLink: (which: "repo" | "releases" | "issue" | "logs" | "data") => ipcRenderer.invoke("pw:open-link", which) as Promise<void>,
  onUpdate: (fn: Listener<UpdateState>) => on("pw:update", fn),
  answer: (card: string, reply: unknown) => ipcRenderer.invoke("pw:answer", card, reply),
  goto: (target: string, about?: string) => ipcRenderer.invoke("pw:goto", target, about),
  machineDo: (machine: string, label: string) => ipcRenderer.invoke("pw:machine-do", machine, label) as Promise<string>,
  hideRun: (id: string) => ipcRenderer.invoke("pw:hide-run", id),
  issueAside: (key: string, aside: boolean) => ipcRenderer.invoke("pw:issue-aside", key, aside),
  ignorePr: (key: string, ignore: boolean) => ipcRenderer.invoke("pw:pr-ignore", key, ignore),
  prsSeen: (keys: string[]) => ipcRenderer.invoke("pw:prs-seen", keys),
  exchangeReply: (id: string, reply: { text?: string; attach?: string[] }) => ipcRenderer.invoke("pw:exchange-reply", id, reply) as Promise<string>,
  exchangesRead: (ids: string[]) => ipcRenderer.invoke("pw:exchanges-read", ids),
  inboxDone: (key: string) => ipcRenderer.invoke("pw:inbox-done", key),
  deployDecide: (key: string, decision: "approved" | "rejected") => ipcRenderer.invoke("pw:deploy-decide", key, decision),
  dismiss: (card: string) => ipcRenderer.invoke("pw:dismiss", card),
  lead: (project: string, session: string) => ipcRenderer.invoke("pw:lead", project, session),
  open: (target: string) => ipcRenderer.invoke("pw:open", target),
  mediaUrl: (file: string) => ipcRenderer.invoke("pw:media-url", file),
  siteIcon: (site: string) => ipcRenderer.invoke("pw:site-icon", site) as Promise<string | undefined>,
  targetMenu: (target: string, copy?: string) => ipcRenderer.invoke("pw:target-menu", target, copy) as Promise<boolean>,
  copyImage: (png: ArrayBuffer) => ipcRenderer.invoke("pw:copy-image", png) as Promise<void>,
  saveAttachment: (data: ArrayBuffer, ext: string) => ipcRenderer.invoke("pw:save-attachment", data, ext),
  droppedPath: (file: File) => webUtils.getPathForFile(file) || undefined,
  keepDropped: (file: string) => ipcRenderer.invoke("pw:keep-dropped", file) as Promise<string>,
  chatOpen: (id: string) => ipcRenderer.invoke("pw:chat-open", id) as Promise<ChatState>,
  chatClose: (id: string) => ipcRenderer.invoke("pw:chat-close", id) as Promise<void>,
  chatSend: (id: string, text: string) => ipcRenderer.invoke("pw:chat-send", id, text) as Promise<void>,
  chatStop: (id: string) => ipcRenderer.invoke("pw:chat-stop", id) as Promise<void>,
  onChat: (fn: (id: string, state: ChatState) => void) => {
    const handler = (_e: unknown, id: string, state: ChatState) => fn(id, state);
    ipcRenderer.on("pw:chat", handler);
    return () => ipcRenderer.removeListener("pw:chat", handler);
  },
  onSnapshot: (fn: Listener<unknown>) => on("pw:snapshot", fn),
  onError: (fn: Listener<string | null>) => on("pw:error", fn),
  onFocusCard: (fn: Listener<string>) => on("pw:focus-card", fn),
  onFocus: (fn: Listener<{ focus: string; url?: string }>) => on("pw:focus", fn),
};

contextBridge.exposeInMainWorld("parawatch", api);

export type ParawatchApi = typeof api;
