/**
 * The pre-checks of a member's escalation (`docs/orchestrator.md`,
 * "Screening: the screener, then the leader"): what DevHub finds
 * suspicious in it, each as a concrete question put to whoever screens it
 * — the screener, then the leader's screening turn — under one heading
 * (`concernsBlock`). A report should stand on its own (no pointer outside
 * itself — 前回, 先ほど, 上記のタスク, as discussed —, every `#12`, `PR
 * 1234` or `Issue 56` resolvable to a URL in it, a title that says the
 * matter in words). A number names something that exists, so its URL is
 * asked about; that a report has no link at all is no finding: what it is
 * about may not exist yet (`SUBJECT_IDENTIFIED` in `model/ruleCards.ts`).
 * **Never a rule that sends one back or refuses its
 * release** (never send back by rule): the screener still
 * decides, these in mind.
 *
 * Pure: no DOM, no Node.
 */

import { blankText } from "./blankText.js";
import { parseGitHubItemUrl } from "./github.js";
import { withoutCode } from "./markdownCode.js";
import { taskMark, type TaskId } from "./orchestrationIds.js";
import type { PendingStep } from "./projectWorkflow.js";

/**
 * Words that point at something outside the brief — an earlier question,
 * the task's state, a talk — as if its reader had been there. 上記 alone is
 * left alone: 「上記の案 A」 points inside.
 */
const OUTSIDE_REFERENCES =
  /前回|先ほど|先程|さっき|例の件|上記の?(?:タスク|件|エスカレーション|質問)|(?:以前|前|過去)の(?:質問|エスカレーション|回答)|この前の|\bas (?:discussed|mentioned) (?:before|earlier|previously)\b|\b(?:previous|earlier|last) (?:escalation|question)\b/giu;

/** `markdown` without what is no prose: its code and its display math. */
function prose(markdown: string): string {
  return withoutCode(markdown).replace(/\$\$[\s\S]*?\$\$/gu, blankText);
}

/**
 * A reference by number: `#12`, `PR 1234`, `PR #1234`, `Issue 56`. A count
 * (`Issue 3 件`) names none.
 */
interface NumberReference {
  readonly text: string;
  readonly number: string;
  /** `#12` alone may be a task, an escalation, a PR or an Issue. */
  readonly hashOnly: boolean;
}

function numberReferences(text: string): NumberReference[] {
  const plain = prose(text)
    // A URL or a link's target is a full reference, not a bare one.
    .replace(/\]\([^)\s]*\)/gu, "]")
    .replace(/<?\b(?:https?|devhub):[^\s>)]+>?/gu, " ")
    .replace(/&#\d+;/gu, " ");
  const found: NumberReference[] = [];
  for (const match of plain.matchAll(
    /\b(PR|Pull Request|pull request|Issue|issue|プルリク(?:エスト)?)\s*#?\s*(\d+)\b(?!\s*[件つ])|(?<![\w/&#])#(\d+)\b/gu,
  )) {
    found.push(
      match[3] === undefined
        ? { text: match[0].trim(), number: match[2]!, hashOnly: false }
        : { text: match[0], number: match[3], hashOnly: true },
    );
  }
  return found;
}

/**
 * The references by number in `text` that nothing in `urls` (the links,
 * and the URLs the body itself carries) points at: each needs its full URL.
 */
export function bareReferences(
  text: string,
  urls: readonly string[],
): readonly string[] {
  const bare = numberReferences(text).filter(({ number, hashOnly }) => {
    const github = new RegExp(`/(?:pull|issues)/${number}(?!\\d)`, "u");
    const escalation = new RegExp(
      `^devhub:(?:escalation|task)/${number}$`,
      "u",
    );
    return !urls.some(
      (url) => github.test(url) || (hashOnly && escalation.test(url)),
    );
  });
  return [...new Set(bare.map((one) => one.text))];
}

/** The URLs a body carries: raw, in `<…>`, or as a link's target. */
export function urlsIn(markdown: string): readonly string[] {
  return [...markdown.matchAll(/\b(?:https?|devhub):[^\s<>)\]]+/gu)].map(
    (match) => match[0],
  );
}

/** The words that point outside the escalation, in its title and body. */
function outsideReferences(request: {
  readonly title: string;
  readonly body: string;
}): string[] {
  return [
    ...new Set(
      [
        ...prose(`${request.title}\n${request.body}`).matchAll(
          OUTSIDE_REFERENCES,
        ),
      ].map((match) => match[0]),
    ),
  ];
}

export interface ScreenedReport {
  readonly title: string;
  readonly body: string;
  readonly links: readonly string[];
  /** Its task's own pull requests, by key (`pullKeysOf`). */
  readonly ownPulls: readonly string[];
}

/** The heading the pre-checks are put to a screener under. */
export const CONCERNS_HEAD =
  "事前確認で以下の点がきになりました。他と合わせてこちらも確認してください。";

/** `lines` under `CONCERNS_HEAD`, one `- ` each; "" when there are none. */
export function concernsBlock(lines: readonly string[]): string {
  return lines.length === 0
    ? ""
    : [CONCERNS_HEAD, ...lines.map((line) => `- ${line}`)].join("\n");
}

/**
 * What DevHub knows of a task's steps when one of its escalations is
 * screened, read from the same
 * workflow `escalation new --step` is checked against: none (no workflow,
 * or none of its states names an `approval` or `exit_approval`), every one
 * proceeded, the ones not proceeded yet and the moves they gate, or not
 * known yet (its Issue or its cards not read: the steps its workflow
 * names, if any).
 */
export type StepFacts =
  | { readonly kind: "none" }
  | { readonly kind: "proceeded" }
  | { readonly kind: "pending"; readonly pending: readonly PendingStep[] }
  | { readonly kind: "unknown"; readonly steps: readonly string[] };

/** What `stepFactsLine` is headed with, for whoever screens to refer to it by. */
export const STEP_FACTS_NAME = "このタスクの工程";

const STEP_FACTS_HEAD = `${STEP_FACTS_NAME} (DevHub が読んだ事実):`;

/**
 * The step facts of task `task`, said to whoever screens its escalation —
 * the screener and the leader's screening turn alike — in every case, so
 * `SCREENER_CRITERIA.stepless` is never guessed at: it applies only while
 * a step is pending. With none pending, `--step` is never to be asked for
 * (on a task with no steps `escalation new --step` is refused: asking for
 * it sends the raiser round in a circle).
 */
export function stepFactsLine(task: TaskId, facts: StepFacts): string {
  const name = taskMark(task);
  const never =
    "--step を付けて上げ直すよう求めてはいけない (基準 4 はこのエスカレーションには当てはまらない)";
  switch (facts.kind) {
    case "none":
      return `${STEP_FACTS_HEAD} ${name} は工程 (承認の段) のないタスクです。このタスクのエスカレーションには --step を付けられない (付けると断られる) ので、${never}。`;
    case "proceeded":
      return `${STEP_FACTS_HEAD} ${name} の工程はどれもマスターの承認が済んでいて、承認待ちの工程はありません。${never}。`;
    case "unknown":
      return facts.steps.length === 0
        ? `${STEP_FACTS_HEAD} ${name} の工程はまだ読めていません (Issue をまだ読めていない)。承認待ちの工程があるとは分からないので、${never}。`
        : `${STEP_FACTS_HEAD} ${name} のワークフローの工程は ${facts.steps.map((one) => `「${one}」`).join("、")} ですが、どれが承認待ちかはまだ読めていません。本文がそのどれかの工程が守る動きをしてよいかを聞いているときだけ基準 4 を当てはめ、ほかのときは --step を付けて上げ直すよう求めてはいけない。`;
    case "pending": {
      const steps = facts.pending
        .map(
          (one) =>
            `「${one.step}」(${one.gates === "enter" ? `状態「${one.state}」に入る` : `今の状態「${one.state}」から出る`})`,
        )
        .join("、");
      return `${STEP_FACTS_HEAD} ${name} のワークフローには、まだマスターの承認がない工程があります: ${steps}。--step のない問いがそのどれかの動きをしてよいかを聞いているなら、答えても工程の承認は記録されません: escalation new --task ${String(task)} --step <工程> … で上げ直すよう差し戻す (基準 4)。そうでない問いには --step を求めない。`;
    }
  }
}

/** What `cardFactsLine` is headed with. */
export const CARD_FACTS_NAME = "このタスクの Issue と PR";

/**
 * The Issue and pull requests of task `task` as DevHub holds them, said to
 * whoever screens its escalation beside its steps, in every case: what of
 * them exists, so a link to one that does not is never asked for. Of
 * anything else the escalation is about (another Issue to be filed) only
 * its own words say whether it exists.
 */
export function cardFactsLine(
  task: TaskId,
  cards: {
    readonly issue: string | undefined;
    readonly pulls: readonly string[];
  },
): string {
  const issue =
    cards.issue === undefined
      ? "Issue はありません"
      : `Issue は ${cards.issue}`;
  const pulls =
    cards.pulls.length === 0
      ? "PR はまだありません"
      : `PR は ${cards.pulls.join("、")}`;
  return `${CARD_FACTS_NAME} (DevHub が読んだ事実): ${taskMark(task)} の ${issue}。${pulls}。ないものの URL は上げた本人にも書けないので、求めてはいけない。`;
}

/**
 * The pre-checks of `report` (see the module): one concrete question per
 * finding, in Japanese, for the screener to weigh with everything else;
 * empty when nothing looks wrong. A number that is one of its task's own
 * pull requests is asked about as such: a member naming its own pull
 * request by number alone is the commonest slip.
 */
export function screeningConcerns(report: ScreenedReport): readonly string[] {
  const own = new Set(
    report.ownPulls.flatMap((key) => {
      const item = parseGitHubItemUrl(key);
      return item === undefined ? [] : [String(item.number)];
    }),
  );
  const lines: string[] = [];
  for (const one of numberReferences(report.title))
    lines.push(
      own.has(one.number)
        ? `題に「${one.text}」とかいてありますが、これは自分自身の PR ${one.number} をさしていませんか？マスターは題を最初に読むので、何の件かが言葉で書かれているか確かめてください。`
        : `題に「${one.text}」と番号がありますが、マスターは題を最初に読みます。何の件かが言葉でわかりますか？`,
    );
  for (const word of outsideReferences(report))
    lines.push(
      `「${word}」とありますが、マスターはこの報告だけを読みます。何を指すかがこの中に書かれていますか？`,
    );
  const urls = [...report.links, ...urlsIn(report.body)];
  const bare = new Set(bareReferences(report.body, urls));
  const seen = new Set<string>();
  for (const one of numberReferences(report.body)) {
    if (!bare.has(one.text) || seen.has(one.text)) continue;
    seen.add(one.text);
    lines.push(
      own.has(one.number)
        ? `本文に「${one.text}」とかいてありますが、これは自分自身の PR ${one.number} をさしていませんか？URL がなくてもマスターがたどれますか？`
        : `本文の「${one.text}」には URL がありません。マスターがどれのことかたどれますか？`,
    );
  }
  return lines;
}
