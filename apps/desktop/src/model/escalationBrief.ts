/**
 * The pre-checks of a member's escalation (`docs/orchestrator.md`, "Screening:
 * the screener, then the leader"): what DevHub finds suspicious in it, each as
 * a concrete question put to whoever screens it. **Never a rule that sends one
 * back or refuses its release**: the screener still decides, these in mind.
 *
 * That a report has no link at all is no finding: what it is about may not
 * exist yet (`SUBJECT_IDENTIFIED` in `model/ruleCards.ts`).
 */

import type { Task } from "./tasks.js";
import { blankText } from "./blankText.js";
import { type GitHubItem, gitHubItemUrl } from "./github.js";
import { withoutCode } from "./markdownCode.js";
import { type TaskNumber, taskMark } from "./orchestrationNumbers.js";
import type { PendingStep } from "./projectWorkflow.js";
import {
  raisedForAStep,
  STEPLESS_CRITERION,
  ASKS_THE_GUARDED,
} from "./ruleCards.js";
import { textParts } from "./textParts.js";
import { findUrls } from "./urlText.js";

/**
 * Words that point at something outside the brief — an earlier question,
 * the task's state, a talk — as if its reader had been there. 上記 alone is
 * left alone: 「上記の案 A」 points inside.
 */
const OUTSIDE_REFERENCES =
  /前回|先ほど|先程|さっき|例の件|上記の?(?:タスク|件|エスカレーション|質問)|(?:以前|前|過去)の(?:質問|エスカレーション|回答)|この前の|\bas (?:discussed|mentioned) (?:before|earlier|previously)\b|\b(?:previous|earlier|last) (?:escalation|question)\b/giu;

/** A link's or a picture's target in Markdown, with one pair of brackets in it at most. */
const LINK_TARGET = /\]\(((?:[^()\s]|\([^()\s]*\))*)\)/gu;

/** Code and display math are no prose. */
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
  const linked = prose(text)
    // A URL or a link's target is a full reference, not a bare one.
    .replace(LINK_TARGET, "]")
    .replace(/&#\d+;/gu, " ");
  const plain = textParts(linked, findUrls(linked))
    .map((part) => (typeof part === "string" ? part : " "))
    .join("");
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

export const stepless = (name: string): string =>
  `${name} は工程 (承認の段) のないタスク`;

/** The references by number in `text` that nothing in `urls` points at. */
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

/** Raw, in `<…>`, or as a link's target. */
export function urlsIn(markdown: string): readonly string[] {
  // Apart from what is written right after it (`](url)|`, `](url),[`).
  return findUrls(markdown.replace(LINK_TARGET, "] $1 ")).map(
    (one) => one.href,
  );
}

function outsideReferences(
  request: Pick<ScreenedReport, "title" | "body">,
): string[] {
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
  readonly ownPulls: readonly GitHubItem[];
}

export const CONCERNS_HEAD =
  "事前確認で以下の点がきになりました。他と合わせてこちらも確認してください。";

export function concernsBlock(lines: readonly string[]): string {
  return lines.length === 0
    ? ""
    : [CONCERNS_HEAD, ...lines.map((line) => `- ${line}`)].join("\n");
}

/**
 * Read from the same workflow `escalation new --step` is checked against.
 * `none`: no workflow, or none of its states names an `approval` or
 * `exit_approval`. `unknown`: its Issue or its cards are not read yet; `steps`
 * are those its workflow names.
 */
export type StepFacts =
  | { readonly kind: "none" }
  | { readonly kind: "proceeded" }
  | { readonly kind: "pending"; readonly pending: readonly PendingStep[] }
  | { readonly kind: "unknown"; readonly steps: readonly string[] };

export const STEP_FACTS_NAME = "このタスクの工程";

const factsHead = (name: string) => `${name} (DevHub が読んだ事実):`;

const STEP_FACTS_HEAD = factsHead(STEP_FACTS_NAME);

export const NO_STEP_ASKED_FOR = "--step を付けて上げ直すよう求めてはいけない";

/**
 * Said in every case, so `SCREENER_CRITERIA.stepless` is never guessed at: it
 * applies only while a step is pending. On a task with no steps `escalation new
 * --step` is refused, so asking for it would send the raiser round in a circle.
 */
export function stepFactsLine(task: TaskNumber, facts: StepFacts): string {
  const name = taskMark(task);
  const never = `${NO_STEP_ASKED_FOR} (${STEPLESS_CRITERION} はこのエスカレーションには当てはまらない)`;
  switch (facts.kind) {
    case "none":
      return `${STEP_FACTS_HEAD} ${stepless(name)}です。このタスクのエスカレーションには --step を付けられない (付けると断られる) ので、${never}。`;
    case "proceeded":
      return `${STEP_FACTS_HEAD} ${name} の工程はどれもマスターの承認が済んでいて、承認待ちの工程はありません。${never}。`;
    case "unknown":
      return facts.steps.length === 0
        ? `${STEP_FACTS_HEAD} ${name} の工程はまだ読めていません (Issue をまだ読めていない)。承認待ちの工程があるとは分からないので、${never}。`
        : `${STEP_FACTS_HEAD} ${name} のワークフローの工程は ${facts.steps.map((one) => `「${one}」`).join("、")} ですが、どれが承認待ちかはまだ読めていません。本文がそのどれかの${ASKS_THE_GUARDED}ときだけ${STEPLESS_CRITERION} を当てはめ、ほかのときは ${NO_STEP_ASKED_FOR}。`;
    case "pending": {
      const steps = facts.pending
        .map(
          (one) =>
            `「${one.step}」(${one.gates === "enter" ? `状態「${one.state}」に入る` : `今の状態「${one.state}」から出る`})`,
        )
        .join("、");
      return `${STEP_FACTS_HEAD} ${name} のワークフローには、まだマスターの承認がない工程があります: ${steps}。--step のない問いがそのどれかの${ASKS_THE_GUARDED}なら、答えても工程の承認は記録されません: ${raisedForAStep(String(task))}よう差し戻す (${STEPLESS_CRITERION})。そうでない問いには --step を求めない。`;
    }
  }
}

export const CARD_FACTS_NAME = "このタスクの Issue と PR";

/**
 * Said in every case, so a link to an Issue or a pull request that does not
 * exist is never asked for. Of anything else the escalation is about (another
 * Issue to be filed) only its own words say whether it exists.
 */
export function cardFactsLine(
  cards: Pick<Task, "number" | "issue" | "pulls">,
): string {
  const issue =
    cards.issue === undefined
      ? "Issue はありません"
      : `Issue は ${gitHubItemUrl(cards.issue)}`;
  const pulls =
    cards.pulls.length === 0
      ? "PR はまだありません"
      : `PR は ${cards.pulls.map(gitHubItemUrl).join("、")}`;
  return `${factsHead(CARD_FACTS_NAME)} ${taskMark(cards.number)} の ${issue}。${pulls}。ないものの URL は上げた本人にも書けないので、求めてはいけない。`;
}

const ownPullAsked = (
  where: string,
  one: ReturnType<typeof numberReferences>[number],
): string =>
  `${where}に「${one.text}」とかいてありますが、これは自分自身の PR ${one.number} をさしていませんか？`;

/**
 * One question per finding; empty when nothing looks wrong. A number that is
 * one of its task's own pull requests is asked about as such: a member naming
 * its own pull request by number alone is the commonest slip.
 */
export function screeningConcerns(report: ScreenedReport): readonly string[] {
  const own = new Set(report.ownPulls.map(({ number }) => String(number)));
  const lines: string[] = [];
  for (const one of numberReferences(report.title))
    lines.push(
      own.has(one.number)
        ? `${ownPullAsked("題", one)}マスターは題を最初に読むので、何の件かが言葉で書かれているか確かめてください。`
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
        ? `${ownPullAsked("本文", one)}URL がなくてもマスターがたどれますか？`
        : `本文の「${one.text}」には URL がありません。マスターがどれのことかたどれますか？`,
    );
  }
  return lines;
}
