/**
 * Cards that are closed. A snapshot carries only the ones closed lately; the rest are asked for
 * when the human looks for them. Runs in the phone app too, so it only works on what it is given.
 */
import type { Card } from "./types.js";

export interface PastQuery {
  /** words that must all be somewhere on the card */
  text?: string;
  project?: string;
  /** how many cards at most, newest first */
  limit: number;
}

export interface PastCards {
  cards: Card[];
  /** how many there are in all, for this text and project */
  total: number;
  /** the projects with a card for this text, most cards first */
  projects: { name: string; n: number }[];
}

const newestFirst = (a: Card, b: Card) => (b.closedAt ?? "").localeCompare(a.closedAt ?? "");

/** The cards closed at or after a moment, newest first. */
export function closedSince(cards: Iterable<Card>, since: string): Card[] {
  return [...cards].filter((c) => c.status === "closed" && (c.closedAt ?? "") >= since).sort(newestFirst);
}

/** The start of the day, on this machine's clock. */
export function dayStart(now = Date.now()): string {
  return new Date(new Date(now).setHours(0, 0, 0, 0)).toISOString();
}

/** Everything a card says, as one text to look in: what was asked, what was answered, what became of it. */
function words(c: Card): string {
  const said = (x: Pick<Card, "title" | "body" | "options" | "action" | "preview" | "answers" | "comments">) => [x.title, x.body, ...(x.options ?? []), x.action, x.preview, ...x.answers.map((a) => a.comment), ...x.comments.map((m) => m.text)];
  return fold([c.id, c.project, c.task, c.from, c.closeNote, ...said(c), ...(c.rounds ?? []).flatMap(said)].filter(Boolean).join("\n"));
}

/** Upper and lower case are the same, and so are the two ways to write a Korean syllable or an accent. */
const fold = (s: string) => s.normalize("NFC").toLowerCase();

/** Tells whether a card has all the words of a search on it. */
export function having(text = ""): (c: Card) => boolean {
  const want = fold(text).split(/\s+/).filter(Boolean);
  if (!want.length) return () => true;
  return (c) => {
    const all = words(c);
    return want.every((w) => all.includes(w));
  };
}

export function pastCards(cards: Iterable<Card>, q: PastQuery): PastCards {
  const has = having(q.text);
  const found = [...cards].filter((c) => c.status === "closed" && has(c));
  const count = new Map<string, number>();
  for (const c of found) count.set(c.project, (count.get(c.project) ?? 0) + 1);
  const mine = q.project === undefined ? found : found.filter((c) => c.project === q.project);
  return {
    cards: mine.sort(newestFirst).slice(0, q.limit),
    total: mine.length,
    projects: [...count].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
  };
}
