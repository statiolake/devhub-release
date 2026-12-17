/**
 * The pre-checks of a member's escalation (`docs/orchestrator.md`,
 * "Screening: the screener, then the leader"): what DevHub finds
 * suspicious in it, each as a concrete question put to whoever screens it
 * — the screener, then the leader's screening turn — under one heading
 * (`concernsBlock`). A report should stand on its own (no pointer outside
 * itself — 前回, 先ほど, 上記のタスク, as discussed —, every `#12`, `PR
 * 1234` or `Issue 56` resolvable to a URL in it, a title that says the
 * matter in words), and a step's approval show its evidence. **Never a
 * rule that sends one back or refuses its release** (the owner: never
 * send back by rule): the screener still decides, these in mind.
 *
 * Pure: no DOM, no Node.
 */

import type { EscalationKind } from "./escalations.js";

/** An approval's evidence: a section of results, under one of these. */
const EVIDENCE_HEADINGS: readonly string[] = [
  "実行結果",
  "テスト結果",
  "出力",
  "動作確認",
  "Evidence",
  "Results",
];

/**
 * Words that point at something outside the brief — an earlier question,
 * the task's state, a talk — as if its reader had been there. 上記 alone is
 * left alone: 「上記の案 A」 points inside.
 */
const OUTSIDE_REFERENCES =
  /前回|先ほど|先程|さっき|例の件|上記の?(?:タスク|件|エスカレーション|質問)|(?:以前|前|過去)の(?:質問|エスカレーション|回答)|この前の|\bas (?:discussed|mentioned) (?:before|earlier|previously)\b|\b(?:previous|earlier|last) (?:escalation|question)\b/giu;

function withoutCode(markdown: string): string {
  const blank = (match: string) => match.replace(/[^\n]/gu, " ");
  return markdown
    .replace(
      /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gmu,
      blank,
    )
    .replace(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/gu, blank)
    .replace(/\$\$[\s\S]*?\$\$/gu, blank);
}

function normalized(heading: string): string {
  return heading
    .replace(/[*_`]/gu, "")
    .replace(/[\s:：]+$/u, "")
    .trim()
    .toLowerCase();
}

/**
 * The text under the first heading that starts with one of `names` (any
 * level), up to the next heading of the same level or above; `undefined`
 * when there is no such heading. Headings inside code do not count.
 */
function sectionText(
  markdown: string,
  names: readonly string[],
): string | undefined {
  const lines = markdown.split("\n");
  const plain = withoutCode(markdown).split("\n");
  const wanted = names.map(normalized);
  for (let index = 0; index < plain.length; index += 1) {
    const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/u.exec(plain[index]!);
    if (heading === null) continue;
    const title = normalized(heading[2]!);
    if (!wanted.some((name) => title.startsWith(name))) continue;
    const level = heading[1]!.length;
    const body: string[] = [];
    for (let next = index + 1; next < plain.length; next += 1) {
      const deeper = /^ {0,3}(#{1,6})\s/u.exec(plain[next]!);
      if (deeper !== null && deeper[1]!.length <= level) break;
      body.push(lines[next]!);
    }
    return body.join("\n").trim();
  }
  return undefined;
}

/** A reference by number: `#12`, `PR 1234`, `PR #1234`, `Issue 56`. */
interface NumberReference {
  readonly text: string;
  readonly number: string;
  /** `#12` alone may be a task, an escalation, a PR or an Issue. */
  readonly hashOnly: boolean;
}

function numberReferences(text: string): NumberReference[] {
  const plain = withoutCode(text)
    // A URL or a link's target is a full reference, not a bare one.
    .replace(/\]\([^)\s]*\)/gu, "]")
    .replace(/<?\b(?:https?|devhub):[^\s>)]+>?/gu, " ")
    .replace(/&#\d+;/gu, " ");
  const found: NumberReference[] = [];
  for (const match of plain.matchAll(
    /\b(PR|Pull Request|pull request|Issue|issue|プルリク(?:エスト)?)\s*#?\s*(\d+)\b|(?<![\w/&#])#(\d+)\b/gu,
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

/** Whether an approval shows what was made: a picture, code or results. */
function hasEvidence(request: {
  readonly body: string;
  readonly attachments: number;
}): boolean {
  return (
    request.attachments > 0 ||
    /^ {0,3}(?:`{3,}|~{3,})/mu.test(request.body) ||
    /!\[[^\]]*\]\([^)]+\)/u.test(withoutCode(request.body)) ||
    sectionText(request.body, EVIDENCE_HEADINGS) !== undefined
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
        ...withoutCode(`${request.title}\n${request.body}`).matchAll(
          OUTSIDE_REFERENCES,
        ),
      ].map((match) => match[0]),
    ),
  ];
}

export interface ScreenedReport {
  readonly kind: EscalationKind;
  readonly title: string;
  readonly body: string;
  readonly links: readonly string[];
  /** The files in its folder (`--attach`): evidence too. */
  readonly attachments: number;
  /** The numbers of its task's own pull requests (`123`), as the task links them. */
  readonly ownPulls: readonly string[];
}

/** The heading the pre-checks are put to a screener under (the owner's words). */
export const CONCERNS_HEAD =
  "事前確認で以下の点がきになりました。他と合わせてこちらも確認してください。";

/** `lines` under `CONCERNS_HEAD`, one `- ` each; "" when there are none. */
export function concernsBlock(lines: readonly string[]): string {
  return lines.length === 0
    ? ""
    : [CONCERNS_HEAD, ...lines.map((line) => `- ${line}`)].join("\n");
}

/**
 * The pre-checks of `report` (see the module): one concrete question per
 * finding, in Japanese, for the screener to weigh with everything else;
 * empty when nothing looks wrong. A number that is one of its task's own
 * pull requests is asked about as such: a member naming its own pull
 * request by number alone is the commonest slip.
 */
export function screeningConcerns(report: ScreenedReport): readonly string[] {
  const own = new Set(report.ownPulls);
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
  if (report.kind === "approval" && !hasEvidence(report))
    lines.push(
      "工程の承認ですが、証拠 (画像・コードブロック・「## 実行結果」の節・添付) が見当たりません。承認してよいとわかる根拠が書かれていますか？",
    );
  return lines;
}
