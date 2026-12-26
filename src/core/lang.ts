/**
 * The language of what parawatch writes to an agent for a project (`parawatch project lang`):
 * the lines `wait` and `inbox` print and the text hooks and the Parawatch app add to a turn. An
 * agent whose turns mostly start from that text drifts to its language, so a project whose human
 * reads Korean gets it in Korean. Card and pull request titles stay as their authors wrote them.
 */
import type { State } from "./state.js";

export const LANGS = ["en", "ko"] as const;
export type Lang = (typeof LANGS)[number];

export function isLang(x: string): x is Lang {
  return (LANGS as readonly string[]).includes(x);
}

/** The language set for a project; English when none is. */
export function langOf(state: Pick<State, "langs">, project: string | undefined): Lang {
  const l = project ? state.langs.get(project) : undefined;
  return l && isLang(l) ? l : "en";
}

export interface Words {
  pr: Record<string, string>;
  /** a change and who made it */
  by: (change: string, who: string) => string;
  news: string;
  handedPr: string;
  handedCard: string;
  theAnswer: string;
  notAnswered: string;
  chose: (n: number, text?: string) => string;
  said: string;
  attached: string;
  comment: string;
  /** after an answer in words on a card with choices: how to ask again on the same card */
  again: (card: string) => string;
  /** an answer to a round the card has moved on from */
  earlier: (round: number) => string;
  dismissed: string;
  /** "N answer(s) on cards and M pull request update(s)" */
  counts: (cards: number, prs: number) => string;
  /** news that arrived after the turn ended (the Stop hook) */
  afterTurn: (counts: string) => string;
  /** news not handled yet (the prompt hook) */
  pending: (counts: string, project?: string) => string;
  actClose: string;
  act: string;
  /** what the Parawatch app queues to a Codex thread */
  codexWake: string;
}

const EN: Words = {
  pr: {
    review: "new review",
    approved: "approved",
    changes_requested: "changes requested",
    commented: "new comment",
    ci_failed: "CI failed",
    ci_passed: "CI passed",
    queued: "entered the merge queue",
    queue_removed: "left the merge queue without merging",
    conflict: "has a merge conflict",
    merged: "merged",
    closed: "closed without merging",
    note: "note",
  },
  by: (change, who) => `${change} by ${who}`,
  news: "news",
  handedPr: "handed to you by the human: its news wakes you from now on",
  handedCard: "handed to you by the human",
  theAnswer: "the answer",
  notAnswered: "not answered yet",
  chose: (n, text) => `chose ${n}${text ? ` (${text})` : ""}`,
  said: "said",
  attached: "attached",
  comment: "comment",
  again: (card) => `no choice made; when you have what they asked for, show it on the same card: parawatch again ${card} "<what is new>" --attach <file>`,
  earlier: (round) => `this answers round ${round}, not the card as it is now`,
  dismissed: "dismissed by the human: no longer needed, do not act on it",
  counts: (cards, prs) => [cards ? `${cards} answer(s) on cards` : "", prs ? `${prs} pull request update(s)` : ""].filter(Boolean).join(" and "),
  afterTurn: (counts) => `Parawatch: ${counts} for this session, which arrived after your turn ended.`,
  pending: (counts, project) => `Parawatch: ${counts} ${project ? `for ${project} ` : ""}that you have not handled yet.`,
  actClose: "Act on them, then `parawatch close <card>`, or `parawatch again <card> \"<what is new>\"` when the human has to look again.",
  act: "Act on them.",
  codexWake: "parawatch: news for this session (the Parawatch app passes it on, as no `parawatch wait` is running):",
};

const KO: Words = {
  pr: {
    review: "새 리뷰",
    approved: "승인됨",
    changes_requested: "변경 요청",
    commented: "새 댓글",
    ci_failed: "CI 실패",
    ci_passed: "CI 통과",
    queued: "머지 큐에 들어감",
    queue_removed: "머지되지 않고 머지 큐에서 빠짐",
    conflict: "머지 충돌",
    merged: "머지됨",
    closed: "머지 없이 닫힘",
    note: "메모",
  },
  by: (change, who) => `${change} (${who})`,
  news: "소식",
  handedPr: "사람이 넘겨줌: 앞으로 이 PR 의 소식이 이 세션을 깨웁니다",
  handedCard: "사람이 넘겨줌",
  theAnswer: "받은 답",
  notAnswered: "아직 답 없음",
  chose: (n, text) => `${n}번 고름${text ? ` (${text})` : ""}`,
  said: "남긴 말",
  attached: "첨부",
  comment: "댓글",
  again: (card) => `아직 고르지 않음. 말한 것이 준비되면 같은 카드로 다시 보여 주세요: parawatch again ${card} "<새로운 점>" --attach <파일>`,
  earlier: (round) => `${round}회차에 대한 답이며 지금 카드에 대한 답이 아님`,
  dismissed: "사람이 닫음: 더 필요 없으니 이 일은 하지 마세요",
  counts: (cards, prs) => [cards ? `카드 답 ${cards}건` : "", prs ? `PR 소식 ${prs}건` : ""].filter(Boolean).join(", "),
  afterTurn: (counts) => `Parawatch: 턴이 끝난 뒤 이 세션에 ${counts}이 왔습니다.`,
  pending: (counts, project) => `Parawatch: ${project ? `${project} 에 ` : ""}아직 처리하지 않은 ${counts}이 있습니다.`,
  actClose: "처리한 뒤 `parawatch close <card>` 로 카드를 닫으세요. 사람이 다시 봐야 하면 `parawatch again <card> \"<새로운 점>\"` 으로 다시 올리세요.",
  act: "처리하세요.",
  codexWake: "parawatch: 이 세션에 온 소식입니다(`parawatch wait` 가 돌고 있지 않아 Parawatch 앱이 전합니다):",
};

export function words(lang: Lang): Words {
  return lang === "ko" ? KO : EN;
}
