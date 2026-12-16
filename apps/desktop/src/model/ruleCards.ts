/**
 * The rule cards (`docs/orchestrator.md`, "Rule cards"): what DevHub tells
 * an agent about the escalation kinds, the screening verdicts, the decoys
 * and the CLI's verbs, written once, here. The charter, the skills,
 * `--help`, the CLI's refusals, the injected texts' defaults and the
 * spec's tables are renderings of these (`askHow`, `kindsTable`, …);
 * `ruleCards.test.ts` holds every surface to the cards.
 *
 * Pure.
 */

import {
  ASKED_KINDS,
  KIND_CARDS,
  type EscalationKind,
  type KindCard,
  type ScreenerVerdict,
  type Words,
} from "./escalations.js";
import type { InjectedTextName } from "./injectedTexts.js";

export { KIND_CARDS, type KindCard, type Words };

// --- Kinds ---------------------------------------------------------------

/** The board's buttons of `kind`, as the cards say them: its own, its special button among them. */
export function kindButtons(kind: EscalationKind): readonly string[] {
  return KIND_CARDS[kind].options ?? [];
}

/**
 * What each of the two records an agent raises is, in one line: said in the
 * help, the skill and the charter, and where one `list` is mistaken for
 * the other's (statiolake/devhub#255).
 */
export const ESCALATION_IS =
  "an escalation (!N) is a question about your task that only the master can decide";
export const BUG_REPORT_IS =
  "a bug report (bug N) says DevHub itself is wrong or lacks something";
/**
 * How an agent asks, in one line (`--help`, refusals): a plain question
 * needs nothing more; a step's approval names the step; muting an event
 * names the event.
 */
export function askHow(language: keyof Words): string {
  return language === "en"
    ? "escalation new --title T --body - asks the master anything (a plain question; --option TEXT for its buttons); add --step S to ask for the approval of your workflow's step S (「すすめてよい」 records it); add --event KIND [--pr URL] to ask to mute an event (「通知を止めてよい」 mutes it)"
    : "マスターに聞くことは escalation new --title T --body - で上げる (ただの問い。ボタンは --option)。ワークフローの工程 S を通る許しなら --step S を足す (「すすめてよい」で承認が記録される)。イベントを止めてよいかなら --event KIND [--pr URL] を足す (「通知を止めてよい」で止まる)";
}

/** The charter's lines on escalations: the principle and each kind (Japanese). */
export function charterKinds(): string {
  const one = (kind: EscalationKind) => {
    const { means, examples, specials } = KIND_CARDS[kind];
    const buttons = kindButtons(kind)
      .map((button) => `「${button}」`)
      .join("/");
    const effect = (specials ?? [])
      .map((special) => {
        switch (special.effect) {
          case "close":
            return `。「${special.button}」でタスクは即座に閉じる`;
          case "approve":
            return `。「${special.button}」でその工程の承認が記録される`;
          case "wait_reset":
            return `。「${special.button}」でタスクは実行枠を使わずにリセットを待ち、リセット後に DevHub がメンバーを再開する`;
          case "reopen":
            return `。「${special.button}」で DevHub がエージェントを閉じてタスクから外し、start_member であなたに次の担当を頼む (プロファイルは profile list を読んで選び直す)`;
          case "suppress":
            return `。「${special.button}」でそのイベントの条件が一度偽と読まれるかタスクが終わるまで通知しない`;
          case "decline_browser":
            return `。マスターがブラウザで操作して返すとエスカレは閉じ、メンバーはすぐ続ける。「${special.button}」(どの答えも) でブラウザの依頼はマスターの言葉とともに断られ、メンバーはすぐ続ける`;
        }
      })
      .join("");
    return `${kind} (${means.ja}${examples === undefined ? "" : `: ${examples.ja}`}${buttons === "" ? "" : `。${buttons}`}${effect})`;
  };
  return `**エスカレーションは、マスターに問うことすべて。どれも同じ 1 つの問い (言葉とボタン) で、答えはすべてリーダーに届く。違いは、何について問うかで決まる、DevHub が答えに規則で添える 1 つの働きだけ**: 工程について問えば (--step) 「すすめてよい」で承認が記録され、イベントについて問えば (--event) 「通知を止めてよい」で止まり、task done の問いは「完了」でタスクを閉じる。何も付けなければただの問いで、何も記録しない。${askHow("ja")}。種類を名前で選ぶことはない (マスターの一括再確認はどの種類も取り下げる。DevHub の不具合はエスカレーションではなく不具合報告 (devhub --tell bug new))。${(Object.keys(KIND_CARDS) as EscalationKind[]).map(one).join("、")}。`;
}

/** The member's skill's list of what it may ask (English Markdown). */
export function memberSkillKinds(): string {
  return ASKED_KINDS.map((kind) => {
    const { means, examples, memberNote, asked } = KIND_CARDS[kind];
    return wrap(
      `- ${asked ?? kind}: ${means.en}${examples === undefined ? "" : ` — ${examples.en}`}.${memberNote === undefined ? "" : ` ${memberNote}`}`,
      74,
      "  ",
    );
  }).join("\n");
}

/** The spec's one table of the kinds ("The kinds"). */
export function kindsTable(): string {
  return table(
    [
      "kind",
      "raised by",
      "for",
      "the board's buttons",
      "special button: what DevHub does by rule",
    ],
    (Object.values(KIND_CARDS) as KindCard[]).map((card) => [
      `\`${card.kind}\``,
      card.raisedBy,
      `${card.means.en}${card.examples === undefined ? "" : `: ${card.examples.en}`}`,
      kindButtons(card.kind)
        .map((button) => `「${button}」`)
        .join(" / ") || "—",
      card.specials === undefined
        ? "—"
        : card.specials
            .map((special) => `「${special.button}」: ${special.does}`)
            .join("; "),
    ]),
  );
}

// --- Verdicts ------------------------------------------------------------

/** A screening verdict's card ("Screening: the screener, then the leader"). */
export interface VerdictCard {
  /** `escalation screen N <verdict>`. */
  readonly verdict: "send-back" | "answer" | "release";
  /** Its own arguments, as the charter writes them. */
  readonly args: Words;
  /** When the screening leader chooses it. */
  readonly when: Words;
  /** What happens (the spec's table). */
  readonly then: string;
}

export const VERDICT_CARDS: readonly VerdictCard[] = [
  {
    verdict: "answer",
    args: { ja: ' --text "<メンバーへの言葉>"', en: " --text T" },
    when: {
      ja: "マスターの代わりに決められる: マスターにしか決められないもの以外はすべて (マスターの決定から決まる、あなたが手配できる、取り消せる選択)。これが既定: 決定ログを引いて決める。言葉はタスクへの指示としてメンバーに届く。",
      en: "the leader can decide it for the person — the default: everything but what only the person can decide (a decision that follows from the person's decisions — search the log first —, something the leader can do or arrange, a choice that can be undone)",
    },
    then: "answered; the leader's words go to the member (its `instruction`, 「リーダーより: …」); not in the decision log",
  },
  {
    verdict: "release",
    args: { ja: "", en: "" },
    when: {
      ja: "マスターにしか決められない (スクリーナーの基準 3) ときだけ。報告がそのまま見せられる。そのボタンでボードに出る。DevHub が報告が自己完結しているか (外を指す言葉がない、#12 や PR 1234 が URL、題名が言葉) と、工程の承認なら証拠を確かめ、足りなければ断る (そのときは send-back)。",
      en: "only the person can settle it",
    },
    then: "on the board as the member wrote it, with its buttons; an approval (`--step`) takes its premise now (the task's `premiseRev`, the pull request's head DevHub reads)",
  },
  {
    verdict: "send-back",
    args: { ja: "", en: "" },
    when: {
      ja: "報告だけで判断できない、またはそのまま見せられない。足りないものを --reason に具体的に書く (メンバーに届き、メンバーが escalation reraise N --add - で足して上げ直す)。",
      en: "the report is not ready for the board, or cannot be judged from itself",
    },
    then: "withdrawn; the reason, naming what is missing, goes to the member (its `instruction`); it raises again with `escalation reraise N --add -` (the rest carried)",
  },
];

/** The charter's lines on the verdicts, the decoy among them (Japanese). */
export function charterVerdicts(): string {
  const decoy = DECOYS.screen_incomplete;
  return [
    ...VERDICT_CARDS.map(
      (card) => `  - ${card.verdict}${card.args.ja}: ${card.when.ja}`,
    ),
    `  - ${decoy.choice}: (誤り。${decoy.right.ja})`,
  ].join("\n");
}

/** The spec's table of the verdicts, the decoy last, answered with `decoyText`. */
export function verdictsTable(decoyText: string): string {
  const decoy = DECOYS.screen_incomplete;
  return table(
    ["verdict", "when", "what happens"],
    [
      ...VERDICT_CARDS.map((card) => [
        `\`${card.verdict}${card.args.en}\``,
        card.when.en,
        card.then,
      ]),
      [
        `\`${decoy.choice}\``,
        'a decoy ("Named wrong turns")',
        `**nothing is raised**; answered: 「${decoyText}」`,
      ],
    ],
  );
}

// --- The screener ----------------------------------------------------------

/**
 * What the screener judges a member's escalation by ("Screening: the
 * screener, then the leader"): written once here, read by its prompt
 * (`model/screener.ts`), the leader's charter, the member's skill and the
 * spec. It sees only the escalation's own text — no history, no
 * transcript — so "can it be decided from this alone" is judged by
 * something that knows nothing else.
 */
export const SCREENER_CRITERIA = {
  selfContained: {
    ja: "自己完結している: 経緯を知らない人がこの文面だけで判断できる。外を指す言葉 (「前回の件」「先ほどの」「上記」) がなく、Issue や PR は URL で書かれ、何が起きたか、何を決めてほしいか、選択肢ごとに何が起きるかが書いてある",
    en: "self-contained: someone who knows nothing of its history can decide from this text alone — no pointer outside it (「前回の件」, 「先ほどの」, 「上記」), every Issue or pull request as its URL, what happened, what is to be decided and what each option leads to",
  },
  worth: {
    ja: "エスカレーションに値する: 上げた本人が自分の作業では決められない、進められない問いがある (経過報告、調べれば分かること、自分で決めてよい実装上の選択ではない)",
    en: "worth escalating: it asks what its raiser cannot settle or do by its own work — not a progress report, not something it can find out, not an implementation choice it may make itself",
  },
  toMaster: {
    ja: "マスターにしか決められない: 取り消せない外への作用 (本番への apply、マージ、リリース、デプロイ、削除、誰かへの連絡、お金)、マスターにしかないもの (サインイン、鍵やトークン、OAuth の承認、アクセス権)、ワークフローの工程の承認 (--step)、イベントの通知を止める許し (--event)。これ以外 (設計・実装・方針の選び方、順番や優先度、どのエージェントに任せるか、マスターの決定から決まること、取り消せる選択) はリーダーがマスターの代わりに決める",
    en: "only the master can decide it: an irreversible effect outside (a production apply, a merge, release, deploy, deletion, a message to someone, money), what only the master has (a sign-in, a key or token, an OAuth approval, access), the approval of a workflow step (`--step`), or muting an event (`--event`). Everything else — a design, implementation or plan choice, an order or priority, which agent does what, what follows from the master's decisions, any choice that can be undone — the leader decides for the master",
  },
} as const satisfies Readonly<Record<string, Words>>;

/** A screener verdict's card. */
export interface ScreenerCard {
  readonly verdict: ScreenerVerdict;
  /** How the board and the CLI name it, to the person. */
  readonly label: string;
  /** When the screener chooses it. */
  readonly when: Words;
  /** What happens (the spec's table). */
  readonly then: string;
}

export const SCREENER_CARDS: Readonly<Record<ScreenerVerdict, ScreenerCard>> = {
  return: {
    verdict: "return",
    label: "差し戻し",
    when: {
      ja: "自己完結していない、またはエスカレーションに値しない。理由には何が足りないか、なぜ値しないかを書く",
      en: "not self-contained, or not worth escalating",
    },
    then: "withdrawn; its reason goes to the raiser (its `instruction`), which completes it and raises it again (`escalation reraise N --add -`) or goes on by itself",
  },
  master: {
    verdict: "master",
    label: "あなたへ",
    when: {
      ja: "自己完結していてエスカレーションに値し、マスターにしか決められない (基準 3)。理由には、なぜリーダーには決められないかを書く",
      en: "self-contained, worth escalating, and only the master can decide it",
    },
    then: "on the board as the member wrote it, past the leader, once the release checks pass (a check about the report sends it back with what is missing; an approval's head not read yet hands it to the leader)",
  },
  leader: {
    verdict: "leader",
    label: "リーダーへ",
    when: {
      ja: "自己完結していてエスカレーションに値し、リーダーがマスターの代わりに決められる (マスターにしか決められないもの以外はすべて。迷うときもこちら)。理由には、なぜリーダーが決められるかを書く",
      en: "self-contained and worth escalating, and the leader can decide it for the master — everything but what only the master can decide, and whatever is in doubt",
    },
    then: "the leader's screening turn, the screener's verdict and reason in its message (why it was handed this): it decides it for the master (`answer`) wherever it can, releases it to the master only when only the master can decide it, or sends it back",
  },
};

/** How a screening that gave no verdict is named, to the person. */
export const SCREENER_FAILED_LABEL = "スクリーナー失敗";

/** The screener's verdict as the board and the CLI say it: its label and reason. */
export function screenerLine(screener: {
  readonly verdict: ScreenerVerdict | "failed";
  readonly reason: string;
  readonly refused?: string;
}): string {
  const label =
    screener.verdict === "failed"
      ? `${SCREENER_FAILED_LABEL} (リーダーへ)`
      : SCREENER_CARDS[screener.verdict].label;
  return `${label}: ${screener.reason}${screener.refused === undefined ? "" : ` — DevHub が出せなかった: ${screener.refused}`}`;
}

/** The charter's and the member skill's lines on the flow (Japanese). */
export function charterScreener(): string {
  const { selfContained, worth, toMaster } = SCREENER_CRITERIA;
  return [
    "メンバーのエスカレーションは、まずスクリーナー (新しいセッション。経緯を知らず文面だけを見る) が審査する。",
    `  - ${selfContained.ja}。`,
    `  - ${worth.ja}。`,
    `  - ${toMaster.ja}。`,
    ...(Object.values(SCREENER_CARDS) as ScreenerCard[]).map(
      (card) => `  - ${card.label} (${card.verdict}): ${card.when.ja}。`,
    ),
    `  - スクリーナーが答えられなかったとき (${SCREENER_FAILED_LABEL}) は、理由を添えてリーダーの審査に回る。`,
  ].join("\n");
}

/** The member skill's lines on the flow (English Markdown). */
export function memberSkillScreener(): string {
  const { selfContained, worth, toMaster } = SCREENER_CRITERIA;
  return [
    "Every escalation you raise is first read by the screener, a fresh session that sees only its text — no history, no transcript. It sends it back to you (with its reason) unless it is:",
    "",
    wrap(`- ${selfContained.en};`, 74, "  "),
    wrap(`- ${worth.en}.`, 74, "  "),
    "",
    wrap(
      `It goes to the master only when ${toMaster.en.split(". Everything else")[0]!.replace(/^only the master can decide it: /u, "it is ")}; everything else goes to the leader, which decides it for the master.`,
      74,
      "",
    ),
  ].join("\n");
}

/** The spec's table of the screener's verdicts. */
export function screenerTable(): string {
  return table(
    ["verdict", "shown as", "when", "what happens"],
    (Object.values(SCREENER_CARDS) as ScreenerCard[]).map((card) => [
      `\`${card.verdict}\``,
      card.label,
      card.when.en,
      card.then,
    ]),
  );
}

// --- Decoys --------------------------------------------------------------

export const DECOY_NAMES = [
  "screen_incomplete",
  "done_not_allowed",
  "done_follow_up",
  "wait_background",
  "second_issue",
  "to_master",
] as const;

export type DecoyName = (typeof DECOY_NAMES)[number];

/** A decoy's card ("Named wrong turns"). */
export interface Decoy {
  readonly name: DecoyName;
  /** The verb or flag that chooses it, as `--help` lists it. */
  readonly trigger: string;
  /** The choice itself, as the verdicts list it (the screening decoy). */
  readonly choice: string;
  /** Who is tempted, and why. */
  readonly why: string;
  /** The right move instead. */
  readonly right: Words;
  /** Its answer (an injected text, so the person may reword it). */
  readonly text: InjectedTextName;
}

export const DECOYS: Readonly<Record<DecoyName, Decoy>> = {
  screen_incomplete: {
    name: "screen_incomplete",
    trigger: "escalation screen N release --incomplete",
    choice: "release --incomplete",
    why: "the screening leader cannot judge and wants the person to",
    right: {
      ja: "情報が足りないならマスターに上げず send-back する",
      en: "send it back to the member until the report can be judged (`send-back`); raising it to the person is wrong here",
    },
    text: "decoy_screen_incomplete",
  },
  done_not_allowed: {
    name: "done_not_allowed",
    trigger: "task done T (in a workflow state without done)",
    choice: "task done T",
    why: "the member or leader thinks the work is finished",
    right: {
      ja: "ワークフローの工程を終える",
      en: 'the workflow says where work is done: the states with `done`; finish its steps (merge, close the Issue, or ask the master with `escalation new`), and DevHub closes the task itself in a `done = "auto"` state',
    },
    text: "decoy_done_not_allowed",
  },
  done_follow_up: {
    name: "done_follow_up",
    trigger: "task done T --follow-up TEXT",
    choice: "task done T --follow-up TEXT",
    why: "the member wants to hand on the rest",
    right: {
      ja: "作業を続けるかマスターにエスカレーションで聞く",
      en: "done means nothing is left: continue the work, or ask the master (`escalation new`); a separate piece of work is the leader's to plan",
    },
    text: "decoy_done_follow_up",
  },
  wait_background: {
    name: "wait_background",
    trigger: "agent wait-background",
    choice: "agent wait-background",
    why: "waiting looks like progress",
    right: {
      ja: "待たずにフォアグラウンドで進めるか、待つものをエスカレーションで言う",
      en: "do not wait: work on in the foreground, or raise an escalation saying what you are waiting for; DevHub tells you when something changes",
    },
    text: "decoy_wait_background",
  },
  second_issue: {
    name: "second_issue",
    trigger: "task link T <an Issue>",
    choice: "task link T <an Issue>",
    why: "the work seems to span two Issues, or the task seems to need its Issue after it was made",
    right: {
      ja: "もう一つの Issue にはタスクを作り、計画で順序を付ける",
      en: "a task has exactly the Issue it was made with: make a task for the other Issue (`task new --issue`) and order the two in the plan",
    },
    text: "decoy_second_issue",
  },
  to_master: {
    name: "to_master",
    trigger: "escalation new --to-master",
    choice: "--to-master",
    why: "the member thinks only the person can help",
    right: {
      ja: "種類を付けてそのまま上げる (リーダーが審査する)",
      en: "every escalation is screened by the leader, which raises what is the person's; just raise it, with its kind",
    },
    text: "decoy_to_master",
  },
};

/** The spec's table of the decoys ("Named wrong turns"). */
export function decoysTable(): string {
  return table(
    ["decoy", "who is tempted, and why", "its answer"],
    Object.values(DECOYS).map((decoy) => [
      `\`${decoy.trigger}\` (\`${decoy.name}\`)`,
      decoy.why,
      decoy.right.en,
    ]),
  );
}

// --- Verbs ---------------------------------------------------------------

/**
 * Who is told of a verb, by the text they are given: the leader (its
 * charter), the gate checker (its brief), a member (`/devhub-member`),
 * anyone DevHub starts (`/devhub`, `/devhub-terminal`, `/devhub-browser`),
 * the person (`--help` only: a caller with no context).
 */
export type VerbReader = "leader" | "gate" | "member" | "anyone" | "person";

/**
 * What a verb does, for the session roles (`main/orchestrator/sessionContext.ts`):
 *
 * - `read`: changes nothing — anyone's, on any subject;
 * - `transcript`: reads an agent's conversation (or waits on it) — read,
 *   and never a screening leader turn's, which judges a report from what
 *   it says;
 * - `upkeep`: the orchestrator's — the plan, the escalations' screening and
 *   withdrawal, its controls, a task's edits — never a member's;
 * - `gate`: upkeep a gate-check turn may do on its own gate;
 * - `act`: work on a task — a member's on its own task only.
 */
export type VerbClass = "read" | "transcript" | "upkeep" | "gate" | "act";

/** A CLI verb's card. */
export interface VerbCard {
  /** How it is typed, as its texts name it. */
  readonly spelled: string;
  /** The head of its entry in `--help`. */
  readonly help: string;
  /** Whose texts tell of it (`VerbReader`). */
  readonly for: readonly VerbReader[];
  /** What it does, for the roles (`VerbClass`): every verb says. */
  readonly class: VerbClass;
}

/**
 * Every verb of `devhub --tell` (`TellVerb`; the test holds the two
 * equal), by its card. A decoy is no verb of its own: it is chosen by
 * its trigger (`DECOYS`).
 */
export const VERB_CARDS = {
  help: {
    spelled: "help",
    help: "usage: devhub --tell",
    for: ["leader", "gate", "anyone"],
    class: "read",
  },
  skill: { spelled: "skill", help: "skill", for: ["anyone"], class: "read" },
  "settings-check": {
    spelled: "settings check",
    help: "settings check",
    for: ["person"],
    class: "read",
  },
  "workspace-list": {
    spelled: "workspace list",
    help: "workspace list",
    for: ["anyone"],
    class: "read",
  },
  "workspace-show": {
    spelled: "workspace show",
    help: "workspace show",
    for: ["anyone"],
    class: "read",
  },
  "workspace-open": {
    spelled: "workspace open",
    help: "workspace open",
    for: ["leader", "anyone"],
    class: "act",
  },
  "workspace-manage": {
    spelled: "workspace manage",
    help: "workspace manage",
    for: ["person"],
    class: "upkeep",
  },
  "workspace-close": {
    spelled: "workspace close",
    help: "workspace close",
    for: ["leader", "anyone"],
    class: "act",
  },
  "profile-list": {
    spelled: "profile list",
    help: "profile list",
    for: ["leader", "anyone"],
    class: "read",
  },
  "agent-list": {
    spelled: "agent list",
    help: "agent list",
    for: ["anyone"],
    class: "read",
  },
  "agent-show": {
    spelled: "agent show",
    help: "agent show",
    for: ["anyone"],
    class: "transcript",
  },
  "agent-new": {
    spelled: "agent new",
    help: "agent new",
    for: ["leader", "member", "anyone"],
    class: "act",
  },
  "agent-manage": {
    spelled: "agent manage",
    help: "agent manage",
    for: ["person"],
    class: "upkeep",
  },
  "agent-rename": {
    spelled: "agent rename",
    help: "agent rename",
    for: ["anyone"],
    class: "act",
  },
  "agent-meta": {
    spelled: "agent meta",
    help: "agent meta",
    for: ["anyone"],
    class: "act",
  },
  "agent-read": {
    spelled: "agent read",
    help: "agent read",
    for: ["leader", "anyone"],
    class: "transcript",
  },
  "agent-send": {
    spelled: "agent send",
    help: "agent send",
    for: ["leader", "gate", "anyone"],
    class: "act",
  },
  "agent-interrupt": {
    spelled: "agent interrupt",
    help: "agent interrupt",
    for: ["anyone"],
    class: "act",
  },
  "agent-requests": {
    spelled: "agent requests",
    help: "agent requests",
    for: ["anyone"],
    class: "transcript",
  },
  "agent-answer": {
    spelled: "agent answer",
    help: "agent answer",
    for: ["leader", "anyone"],
    class: "act",
  },
  "agent-forward": {
    spelled: "agent forward",
    help: "agent forward",
    for: ["leader", "anyone"],
    class: "act",
  },
  "agent-wait": {
    spelled: "agent wait",
    help: "agent wait <a>",
    for: ["anyone"],
    class: "transcript",
  },
  "agent-wait-many": {
    spelled: "agent wait --any",
    help: "agent wait --any",
    for: ["anyone"],
    class: "transcript",
  },
  "agent-stop": {
    spelled: "agent stop",
    help: "agent stop",
    for: ["leader", "anyone"],
    class: "act",
  },
  "agent-restart": {
    spelled: "agent restart",
    help: "agent restart",
    for: ["leader", "anyone"],
    class: "act",
  },
  "session-list": {
    spelled: "session list",
    help: "session list",
    for: ["anyone"],
    class: "transcript",
  },
  "session-meta": {
    spelled: "session meta",
    help: "session meta",
    for: ["anyone"],
    class: "act",
  },
  "agent-resume": {
    spelled: "agent resume",
    help: "agent resume",
    for: ["leader", "anyone"],
    class: "act",
  },
  "group-ask": {
    spelled: "group ask",
    help: "group ask",
    for: ["anyone"],
    class: "act",
  },
  "group-show": {
    spelled: "group show",
    help: "group show",
    for: ["anyone"],
    class: "read",
  },
  "issue-actions": {
    spelled: "issue actions",
    help: "issue actions",
    for: ["leader", "anyone"],
    class: "read",
  },
  "issue-assign": {
    spelled: "issue assign",
    help: "issue assign",
    for: ["leader", "member", "anyone"],
    class: "act",
  },
  browser: {
    spelled: "browser",
    help: "browser navigate",
    for: ["leader", "member", "anyone"],
    class: "act",
  },
  pane: {
    spelled: "pane",
    help: "pane split",
    for: ["anyone"],
    class: "act",
  },
  "pane-read": {
    spelled: "pane list",
    help: "pane list",
    for: ["anyone"],
    class: "read",
  },
  term: {
    spelled: "term",
    help: "term type",
    for: ["anyone"],
    class: "act",
  },
  "term-read": {
    spelled: "term capture",
    help: "term capture",
    for: ["anyone"],
    class: "read",
  },
  usage: {
    spelled: "usage",
    help: "usage  ",
    for: ["leader", "anyone"],
    class: "read",
  },
  "usage-tokens": {
    spelled: "usage --by",
    help: "usage --by",
    for: ["anyone"],
    class: "transcript",
  },
  "secrets-set": {
    spelled: "secrets set",
    help: "secrets set",
    for: ["person"],
    class: "act",
  },
  "file-sending": {
    spelled: "file-sending",
    help: "file-sending",
    for: ["person"],
    class: "act",
  },
  "terminal-access": {
    spelled: "terminal-access",
    help: "terminal-access",
    for: ["person"],
    class: "act",
  },
  "secrets-list": {
    spelled: "secrets list",
    help: "secrets list",
    for: ["person"],
    class: "act",
  },
  "secrets-delete": {
    spelled: "secrets delete",
    help: "secrets delete",
    for: ["person"],
    class: "act",
  },
  "extensions-list": {
    spelled: "extensions list",
    help: "extensions list",
    for: ["person"],
    class: "act",
  },
  "extensions-update": {
    spelled: "extensions update",
    help: "extensions update",
    for: ["person"],
    class: "act",
  },
  "extensions-forget": {
    spelled: "extensions forget",
    help: "extensions forget",
    for: ["person"],
    class: "act",
  },
  "command-list": {
    spelled: "command list",
    help: "command list",
    for: ["anyone"],
    class: "read",
  },
  run: {
    spelled: "run",
    help: "run <command-id>",
    for: ["anyone"],
    class: "act",
  },
  focus: {
    spelled: "focus",
    help: "focus",
    for: ["leader", "anyone"],
    class: "act",
  },
  "debug-keys": {
    spelled: "debug keys",
    help: "debug keys",
    for: ["person"],
    class: "act",
  },
  perf: { spelled: "perf", help: "perf", for: ["person"], class: "act" },
  "debug-cpu-profile": {
    spelled: "debug cpu-profile",
    help: "debug cpu-profile",
    for: ["person"],
    class: "act",
  },
  notify: { spelled: "notify", help: "notify", for: ["anyone"], class: "act" },
  link: {
    spelled: "link",
    help: "link agent",
    for: ["leader", "member"],
    class: "read",
  },
  board: {
    spelled: "board",
    help: "board",
    for: ["member", "anyone"],
    class: "read",
  },
  status: {
    spelled: "status",
    help: "status <task",
    for: ["leader", "anyone"],
    class: "read",
  },
  "task-new": {
    spelled: "task new",
    help: "task new",
    for: ["leader", "anyone"],
    class: "act",
  },
  "task-edit": {
    spelled: "task edit",
    help: "task edit",
    for: ["leader", "member"],
    class: "upkeep",
  },
  "task-deadline": {
    spelled: "task deadline",
    help: "task deadline",
    for: ["leader"],
    class: "upkeep",
  },
  "task-after": {
    spelled: "task after",
    help: "task after",
    for: ["leader"],
    class: "upkeep",
  },
  "task-before": {
    spelled: "task before",
    help: "task after",
    for: ["leader"],
    class: "upkeep",
  },
  "task-deps-set": {
    spelled: "task deps set",
    help: "task deps set",
    for: ["leader"],
    class: "upkeep",
  },
  "task-priority": {
    spelled: "task priority",
    help: "task priority set",
    for: ["leader", "anyone"],
    class: "upkeep",
  },
  "task-plan": {
    spelled: "task plan",
    help: "task plan",
    for: ["leader", "gate"],
    class: "read",
  },
  "task-gate-new": {
    spelled: "task gate new",
    help: "task gate new",
    for: ["leader"],
    class: "upkeep",
  },
  "task-gate-pass": {
    spelled: "task gate pass",
    help: "task gate pass",
    for: ["leader", "gate"],
    class: "gate",
  },
  "task-gate-wait": {
    spelled: "task gate wait",
    help: "task gate wait",
    for: ["leader", "gate"],
    class: "gate",
  },
  "task-gate-edit": {
    spelled: "task gate edit",
    help: "task gate edit",
    for: ["leader"],
    class: "gate",
  },
  "task-gate-remove": {
    spelled: "task gate remove",
    help: "task gate remove",
    for: ["leader"],
    class: "upkeep",
  },
  sure: {
    spelled: "sure",
    help: "sure <confirm-id>",
    for: ["leader"],
    class: "act",
  },
  "task-link": {
    spelled: "task link",
    help: "task link",
    for: ["leader", "member"],
    class: "act",
  },
  "task-unlink": {
    spelled: "task unlink",
    help: "task unlink",
    for: ["leader", "member"],
    class: "act",
  },
  "task-bind": {
    spelled: "task bind",
    help: "task bind",
    for: ["leader"],
    class: "upkeep",
  },
  "task-unbind": {
    spelled: "task unbind",
    help: "task bind <t> <a>... | task unbind",
    for: ["person"],
    class: "upkeep",
  },
  "task-done": {
    spelled: "task done",
    help: "task done",
    for: ["leader", "member", "anyone"],
    class: "act",
  },
  "task-drop": {
    spelled: "task drop",
    help: "task drop",
    for: ["leader", "anyone"],
    class: "upkeep",
  },
  "task-cleanup": {
    spelled: "task cleanup",
    help: "task cleanup",
    for: ["leader"],
    class: "upkeep",
  },
  "task-show": {
    spelled: "task show",
    help: "task show",
    for: ["leader", "gate", "member", "anyone"],
    class: "read",
  },
  "task-list": {
    spelled: "task list",
    help: "task list",
    for: ["anyone"],
    class: "read",
  },
  "task-workflow-enter": {
    spelled: "task workflow enter",
    help: "task workflow enter",
    for: ["leader", "member"],
    class: "upkeep",
  },
  "escalation-new": {
    spelled: "escalation new",
    help: "escalation new",
    for: ["leader", "member"],
    class: "act",
  },
  "bug-new": {
    spelled: "bug new",
    help: "bug new",
    for: ["leader", "member", "anyone"],
    class: "act",
  },
  "bug-list": {
    spelled: "bug list",
    help: "bug list",
    for: ["leader", "member", "anyone"],
    class: "read",
  },
  "bug-show": {
    spelled: "bug show",
    help: "bug show",
    for: ["leader", "member", "anyone"],
    class: "read",
  },
  "bug-separate": {
    spelled: "bug separate",
    help: "bug separate",
    for: ["leader", "member", "anyone"],
    class: "act",
  },
  "bug-edit": {
    spelled: "bug edit",
    help: "bug edit",
    for: ["leader", "member", "anyone"],
    class: "act",
  },
  "escalation-reraise": {
    spelled: "escalation reraise",
    help: "escalation reraise",
    for: ["leader", "member"],
    class: "act",
  },
  "escalation-show": {
    spelled: "escalation show",
    help: "escalation show",
    for: ["leader", "member", "anyone"],
    class: "read",
  },
  "escalation-list": {
    spelled: "escalation list",
    help: "escalation list",
    for: ["leader"],
    class: "read",
  },
  "escalation-edit": {
    spelled: "escalation edit",
    help: "escalation edit",
    for: ["leader", "member"],
    class: "act",
  },
  "escalation-screen": {
    spelled: "escalation screen",
    help: "escalation screen",
    for: ["leader"],
    class: "upkeep",
  },
  "escalation-withdraw": {
    spelled: "escalation withdraw",
    help: "escalation withdraw",
    for: ["leader"],
    class: "upkeep",
  },
  "decisions-search": {
    spelled: "decisions search",
    help: "decisions search",
    for: ["leader"],
    class: "read",
  },
  "decisions-show": {
    spelled: "decisions show",
    help: "decisions show",
    for: ["person"],
    class: "read",
  },
  "orchestrator-start": {
    spelled: "orchestrator start",
    help: "orchestrator start",
    for: ["person"],
    class: "upkeep",
  },
  "orchestrator-status": {
    spelled: "orchestrator status",
    help: "orchestrator status",
    for: ["person"],
    class: "read",
  },
  "orchestrator-stop": {
    spelled: "orchestrator stop",
    help: "orchestrator stop",
    for: ["person"],
    class: "upkeep",
  },
  "orchestrator-restart": {
    spelled: "orchestrator restart",
    help: "orchestrator stop | restart",
    for: ["person"],
    class: "upkeep",
  },
  "orchestrator-mode": {
    spelled: "orchestrator mode",
    help: "orchestrator mode",
    for: ["person"],
    class: "upkeep",
  },
  "orchestrator-pause": {
    spelled: "orchestrator pause",
    help: "orchestrator pause",
    for: ["person"],
    class: "upkeep",
  },
  "orchestrator-resume": {
    spelled: "orchestrator resume",
    help: "orchestrator pause | resume",
    for: ["person"],
    class: "upkeep",
  },
  "orchestrator-recheck": {
    spelled: "orchestrator recheck",
    help: "orchestrator recheck",
    for: ["person"],
    class: "upkeep",
  },
  "orchestrator-forks": {
    spelled: "orchestrator forks",
    help: "orchestrator forks [",
    for: ["person"],
    class: "read",
  },
  "orchestrator-forks-stop": {
    spelled: "orchestrator forks stop",
    help: "orchestrator forks stop",
    for: ["person"],
    class: "upkeep",
  },
  "orchestrator-forks-drop": {
    spelled: "orchestrator forks drop",
    help: "orchestrator forks drop",
    for: ["person"],
    class: "upkeep",
  },
  "orchestrator-events": {
    spelled: "orchestrator events",
    help: "orchestrator events",
    for: ["person"],
    class: "read",
  },
  "orchestrator-emit": {
    spelled: "orchestrator emit",
    help: "orchestrator emit",
    for: ["person"],
    class: "upkeep",
  },
  "orchestrator-timer-list": {
    spelled: "orchestrator timer list",
    help: "orchestrator timer list",
    for: ["person"],
    class: "read",
  },
} as const satisfies Readonly<Record<string, VerbCard>>;

/** The verbs that have a card. */
export type CardedVerb = keyof typeof VERB_CARDS;

/** The verbs whose card's class is one of `classes`. */
export function verbsOfClass(
  ...classes: readonly VerbClass[]
): ReadonlySet<CardedVerb> {
  return new Set(
    (Object.keys(VERB_CARDS) as CardedVerb[]).filter((verb) =>
      classes.includes(VERB_CARDS[verb].class),
    ),
  );
}

/** The spec's table of who is told of each verb ("Rule cards"). */
export function verbsTable(): string {
  const readers: readonly VerbReader[] = [
    "leader",
    "gate",
    "member",
    "anyone",
    "person",
  ];
  return table(
    ["reader", "verbs"],
    readers.map((reader) => [
      reader,
      Object.values(VERB_CARDS)
        .filter((card) => (card.for as readonly VerbReader[]).includes(reader))
        .map((card) => `\`${card.spelled}\``)
        .join(", "),
    ]),
  );
}

// --- Rendering -------------------------------------------------------------

/** A Markdown table. */
function table(
  head: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...rows.map(line)].join(
    "\n",
  );
}

/** `text` wrapped at `width` columns, lines after the first indented by `indent`. */
export function wrap(text: string, width: number, indent: string): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line === "" ? word : `${line} ${word}`;
    if (next.length > width && line !== "") {
      lines.push(line);
      line = `${indent}${word}`;
    } else line = next;
  }
  lines.push(line);
  return lines.join("\n");
}

/** `text` as a description in `--help`: wrapped in its column (35 spaces in, 76 wide). */
export function helpColumn(text: string): string {
  const indent = " ".repeat(35);
  return `${indent}${wrap(text, 41, "").split("\n").join(`\n${indent}`)}`;
}
