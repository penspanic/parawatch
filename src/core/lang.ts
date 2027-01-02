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
  counts: (cards: number, prs: number, replies?: number) => string;
  /** the human's own words follow, then what they are about: their earlier words, the answer, the last report since */
  wrote: string;
  about: string;
  theySaid: (at: string) => string;
  youSaid: (at: string) => string;
  youReported: (n: number, at: string) => string;
  replyAct: string;
  /** news that arrived after the turn ended (the Stop hook) */
  afterTurn: (counts: string) => string;
  /** news not handled yet (the prompt hook) */
  pending: (counts: string, project?: string) => string;
  /** first words of the text that asks an agent about what it left only in chat; the log is searched for them */
  leftHead: string;
  /** what was left, and what to do; `lead`: a lead runs the project and this session is not it */
  left: (questions: string[], files: string[], lead: boolean) => string;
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
  counts: (cards, prs, replies) => [replies ? `${replies} message(s) from the human` : "", cards ? `${cards} answer(s) on cards` : "", prs ? `${prs} pull request update(s)` : ""].filter(Boolean).join(" and "),
  wrote: "The human wrote to you in Parawatch:",
  about: "They wrote it while reading this:",
  theySaid: (at) => `They had said (${at}):`,
  youSaid: (at) => `You answered (${at}):`,
  youReported: (n, at) => `Your last of ${n} report(s) since (${at}):`,
  replyAct: "Treat it like a message they typed in this session. They read the last message of your turn in Parawatch, so put the whole answer there.",
  afterTurn: (counts) => `Parawatch: ${counts} for this session, which arrived after your turn ended.`,
  pending: (counts, project) => `Parawatch: ${counts} ${project ? `for ${project} ` : ""}that you have not handled yet.`,
  leftHead: "Parawatch: your turn ended with something for the human only in chat, on no card.",
  left: (questions, files, lead) =>
    [
      ...questions.map((q) => `asked: ${q}`),
      ...(files.length ? [`sent: ${files.join(", ")}`] : []),
      `The human answers on cards and can miss it here. Put it on a card now: \`parawatch ask\` for a decision, \`parawatch try\` for something to look at, with the files attached, or \`parawatch again\` on the card it belongs to. Say in the body when nothing waits for the answer.${lead ? " If a lead started you, send it to the lead with the files instead of opening a card." : ""}`,
      "If it is already on a card or already settled, end the turn without repeating it.",
    ].join("\n"),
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
  counts: (cards, prs, replies) => [replies ? `사람이 쓴 말 ${replies}건` : "", cards ? `카드 답 ${cards}건` : "", prs ? `PR 소식 ${prs}건` : ""].filter(Boolean).join(", "),
  wrote: "사람이 Parawatch 에서 이 세션에 쓴 말:",
  about: "아래를 읽으며 쓴 말입니다.",
  theySaid: (at) => `그때 사람이 한 말(${at}):`,
  youSaid: (at) => `그때 한 답(${at}):`,
  youReported: (n, at) => `그 뒤 보고 ${n}건 가운데 마지막(${at}):`,
  replyAct: "이 세션에 직접 입력한 말과 똑같이 다루세요. 사람은 턴의 마지막 메시지를 Parawatch 에서 읽으니 답 전체를 거기에 쓰세요.",
  afterTurn: (counts) => `Parawatch: 턴이 끝난 뒤 이 세션에 ${counts}이 왔습니다.`,
  pending: (counts, project) => `Parawatch: ${project ? `${project} 에 ` : ""}아직 처리하지 않은 ${counts}이 있습니다.`,
  leftHead: "Parawatch: 사람이 보거나 답할 것을 카드 없이 채팅에만 남기고 턴을 끝냈습니다.",
  left: (questions, files, lead) =>
    [
      ...questions.map((q) => `물은 것: ${q}`),
      ...(files.length ? [`보낸 것: ${files.join(", ")}`] : []),
      `사람은 카드에서 답하므로 채팅에 둔 것은 놓칠 수 있습니다. 지금 카드로 올리세요. 결정은 \`parawatch ask\`, 눈으로 볼 것은 \`parawatch try\` 로 파일을 붙여 올리고, 이미 있는 카드의 일이면 \`parawatch again\` 을 쓰세요. 답을 기다리지 않는 것이면 본문에 그렇게 적으세요.${lead ? " 리드가 띄운 세션이면 카드를 열지 말고 파일과 함께 리드에게 보내세요." : ""}`,
      "이미 카드에 있거나 정해진 일이면 되풀이하지 말고 턴을 끝내세요.",
    ].join("\n"),
  actClose: "처리한 뒤 `parawatch close <card>` 로 카드를 닫으세요. 사람이 다시 봐야 하면 `parawatch again <card> \"<새로운 점>\"` 으로 다시 올리세요.",
  act: "처리하세요.",
  codexWake: "parawatch: 이 세션에 온 소식입니다(`parawatch wait` 가 돌고 있지 않아 Parawatch 앱이 전합니다):",
};

export function words(lang: Lang): Words {
  return lang === "ko" ? KO : EN;
}

/** What a before and an after are called on a card written in the language of `text`. */
export function beforeAfter(text: string): [string, string] {
  return /[가-힣]/.test(text) ? ["전", "후"] : ["Before", "After"];
}

const BEFORE = /^(before|전|이전|고치기 전|바꾸기 전)$/i;
const AFTER = /^(after|후|이후|고친 뒤|고친 후|바꾼 뒤|바꾼 후)$/i;

/** Whether two captions say nothing but before and after, in that order or the other. */
export function isBeforeAfter(a: string, b: string): boolean {
  return (BEFORE.test(a.trim()) && AFTER.test(b.trim())) || (AFTER.test(a.trim()) && BEFORE.test(b.trim()));
}

const BOTH_TIMES = /\bbefore\s*(?:and|&|\/|,|-|vs\.?)\s*after\b|(?<![\d분초시간일오]\s?)전후(?![가-힣])|(?<![분초시간일오]\s?)전\s*[·/,]\s*후(?![가-힣])|(?<!오)전(?:과|이랑|하고)\s*[후뒤]/i;
const TWO_SIDES = /\bleft\b[\s\S]*\bright\b|왼쪽[\s\S]*오른쪽|윗줄[\s\S]*아랫줄|(?<![가-힣])위(?:가|는)?\s[\s\S]*아래|\btop\b[\s\S]*\bbottom\b/i;
const TWO_STATES = /\b(before|after|now|old|new|on|off)\b|(?<![가-힣])(전|후|지금|기존|이전|이후|끔|켬)(?![가-힣])|(?<![가-힣])(전이|전이고|전은|후가|후는|지금이|고친|바꾼|고치기)(?![가-힣])/i;

/** Whether a caption says that its one picture holds both a before and an after. */
export function saysJoined(caption: string): boolean {
  return BOTH_TIMES.test(caption) || (TWO_SIDES.test(caption) && TWO_STATES.test(caption));
}
