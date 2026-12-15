/**
 * The release checks (`docs/orchestrator.md`, "Screening: the screener,
 * then the leader"): what keeps a member's escalation from going to the board as it
 * was written. Nothing is checked when one is raised but an empty body;
 * here, when the leader's screening turn releases it, every kind needs a
 * report that stands on its own — no pointer outside itself (前回, 先ほど,
 * 上記のタスク, as discussed), every `#12`, `PR 1234` or `Issue 56`
 * resolvable to a URL in it, a title that says the matter in words — and a
 * step's approval its evidence (a picture, a code block, real output, or an
 * attachment).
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

export interface ReleaseRequest {
  readonly kind: EscalationKind;
  readonly title: string;
  readonly body: string;
  readonly links: readonly string[];
  /** The files in its folder (`--attach`): evidence too. */
  readonly attachments: number;
}

/**
 * The release checks (see the module): what keeps escalation `request`
 * from the board, each with how to fix it; empty when nothing does. Every
 * kind: it stands on its own (no pointer outside it, every number
 * resolvable to a URL in it, a title in words). An `approval`: evidence (a
 * picture, a code block, real output, or an attachment). The step a
 * `approval` is for is the service's to check (it knows the task's
 * workflow).
 */
export function releaseProblems(request: ReleaseRequest): readonly string[] {
  const problems: string[] = [];
  const numbered = numberReferences(request.title);
  if (numbered.length > 0)
    problems.push(
      `the title refers to ${numbered.map((one) => one.text).join(", ")} by number: the person reads the title first, and it must say the matter in words. Send it back for a title that does.`,
    );
  const outside = outsideReferences(request);
  if (outside.length > 0)
    problems.push(
      `${outside.map((one) => `「${one}」`).join(", ")} points outside the report: the person reads it alone. Send it back for the member to say here what it was.`,
    );
  const bare = bareReferences(request.body, [
    ...request.links,
    ...urlsIn(request.body),
  ]);
  if (bare.length > 0)
    problems.push(
      `the body refers to ${bare.join(", ")} by number alone: send it back for the full URLs.`,
    );
  if (request.kind === "approval" && !hasEvidence(request))
    problems.push(
      "a step's approval needs evidence: a picture, a code block, real output (a '## 実行結果' section) or an attachment. Send it back for the member to add it.",
    );
  return problems;
}
