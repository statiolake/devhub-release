/**
 * The rule cards (`docs/orchestrator.md`, "Rule cards"): what DevHub tells an
 * agent about the escalation kinds, the screening verdicts, the decoys and the
 * CLI's verbs. Lists and tables of them are renderings of these
 * (`ruleCards.test.ts`); the sentences of the charter, the skills and the
 * injected texts are worded where they are said.
 */

import { IRREVERSIBLE, IRREVERSIBLE_IS } from "./irreversibleActs.js";
import type { AgentId } from "./ids.js";
import type { ScreenVerdict, RaisedBy } from "./screening.js";
import {
  ASKED_KIND_FLAG,
  ASKED_KINDS,
  KIND_CARDS,
  kindOptions,
  ruledKinds,
  type EscalationKind,
  type KindCard,
  type Words,
  SUPPRESS_YES,
  APPROVE_YES,
  DONE_YES,
  OPTION_IS_FOR,
} from "./escalationKinds.js";
import type { EscalationScreener, ScreenerVerdict } from "./escalations.js";
import type { InjectedTextName } from "./injectedTexts.js";
import type { ReasonReader } from "./refusal.js";
import { charCells } from "./terminalCells.js";

export { KIND_CARDS, type KindCard, type Words };

/** Its own, its special button among them. */
export function kindButtons(kind: EscalationKind): readonly string[] {
  return kindOptions(kind) ?? [];
}

/**
 * Said in the help, the skill and the charter, and where one `list` is mistaken
 * for the other's (`TROUBLE_IS`).
 */
export const ESCALATION_IS =
  "エスカレーション (!N) は、自分のタスクについてマスターにしか決められない問い";

export const SCREENED = "スクリーナーが読み、マスターのものはマスターに上がる";

export const MEMBERS_SCREENED =
  "スクリーナーが読み、リーダーかマスターが答える";
export const LEADERS_SCREENED =
  "スクリーナーが読み、マスターにしか決められないものだけがボードに出る";
export const BACK_TO_LEADER =
  "差し戻されたもの・リーダーが決められるとされたものは取り下げられて理由がリーダーに届く";
export const DRAFT_UNTIL = "番が終わるまではタスクの下書き";
export const DRAFT_SHOWN_WHEN =
  "タスクのメンバーが動いておらず、ほかのエスカレーションが出ていないとき";
export const RAISED_BY_NO_AGENT =
  "エージェントの外 (マスターのターミナル、DevHub が起動していないプログラム) から上げたものも同じ道で、答えも取り下げもリーダーに届く";
export const READ_AS_IT_IS = "マスターがそのまま読めるように";
export const LEADER_REWRITES_NONE =
  "リーダーはメンバーのエスカレーションの文面を直さない";

/** Of what no task's leader raised. */
export const ON_TRACKING =
  "追跡用タスクの上のものなので、答えはメインリーダーが受けて動く";

const REFUSED_AND_ON = "断られ、メンバーはすぐ続ける";

export const CARDS_SETTLED =
  "タスクの Issue とすべての PR が閉じたかマージ済み";

/** `evidence` is how the evidence is given. */
export const doneReport = (evidence = ""): string =>
  `したこと、その証拠${evidence}、残りがないこと`;

/** Where an Agent told of no such request looks for those there are. */
export const seeItsRequests = (agentId: AgentId): string =>
  `devhub --tell agent requests ${agentId} で確かめてください。`;

/** What a delivery to a forked leader ends with, before the main leader's id. */
export const FORK_MARK = "(fork。メインリーダーは";

export const ONLY_ITS_RAISER_EDITS = "直せるのは上げた本人だけ";

export const LEADER_MEMORY_HEAD = "■ リーダーの記憶";

export const MASTER_MENDS_MEMORY = "マスターが Orchestrator の画面で直す";
export const LINE_REWRITTEN = '--text "<書き直した 1 行>"';

export const TROUBLE_RELEASE = 'release --reason "<確かめたこと>"';

export const FORMER_PICTURE = "escalation show <id> --body に出るパスのまま";

const ONE_QUESTION = "いま確認したいことを 1 つの問い";
const UNIDENTIFIED = "対象が特定できないもの";
export const LEADER_DECIDES = "リーダーが自分で決められる";
export const ASKS_THE_GUARDED = "工程が守る動きをしてよいかを聞いている";
export const NOT_YOURS_ONLY = "回答してはいけない部類だけ";

export const AT_HAND = `手元のもの (本文、Issue と PR、「${LEADER_MEMORY_HEAD}」)`;

export const MEMBER_WORDS = '--text "<メンバーへの言葉>"';

export const FOR_WHY = '--reason "<理由>"';

/** Every text that sends a leader to a proxy answer spells its arguments so. */
export const PROXY_ANSWER = `answer ${MEMBER_WORDS} ${FOR_WHY}`;

export const PROXY_RELEASE = `release ${FOR_WHY}`;

export const OPTIONS_ARE_BUTTONS =
  "--option で選択肢を付けると、マスターはボタンで答えられる";

export const BOARD_IS_THE_MASTERS =
  "ボードに出たものに答えるのはマスターだけです。";

export const FIXED_AND_ANEW = "直して escalation new で新しく上げ直す";

export const TROUBLE_CASES = [
  "行き詰まった",
  "動かない",
  "断られた",
  "通知や断りが不適当で何もできない",
] as const;

export const TROUBLE_IS = `困りごと (trouble N) は、${TROUBLE_CASES.join("・")}という知らせ`;
/**
 * The title a member raises its plan under before a large change, for the
 * leader to agree to.
 */
export const PLAN_FIRST_TITLE = "方針: …";
/** What a leader's answer to it begins with where it agrees. */
export const PLAN_AGREED = "LGTM";
export const raiseTrouble = (task: string): string =>
  `devhub --tell trouble new --title "<題>" --body - --task ${task}`;
/**
 * The bound on applying the master's answer to other open escalations: however
 * alike one looks.
 */
export const NO_PROXY_FOR_MASTERS_OWN =
  "ただし、マスターしか判断してはいけないとされている内容は、同じに見えても代理回答しないでください";
/**
 * Who names the contact (`--agent`): the rule `Escalations` refuses by. One
 * raised by no agent (the person's terminal) may name none.
 */
export const CONTACT_RULE =
  "タスクにエージェントがいれば、エージェントが上げるときは --agent <そのタスクのエージェント> で問いの元 (答えの届くエージェント) を名指します。リーダーが上げるときも要ります (メンバーが上げるときは、名指さなければ自分です)";

/**
 * How changed words are raised, in the words the raiser reads. It stands on its
 * own, never the earlier text with something appended, and is judged so by the
 * screener (`SCREENER_CRITERIA.selfContained`). The flags to name again come
 * with the rules `escalation new` refuses by (`raiseConstraints`), so following
 * it is refused for nothing.
 */
export const RAISE_NEW = `escalation new で新しいエスカレーションとして上げてください。前の文面に書き足すのではなく、前の情報と新しく分かったこと・聞きたいことを合わせて、${ONE_QUESTION}として題 (--title) と本文 (--body -) を書きます。何も引き継がれないので、要るものは付け直します (${raiseFlags()}。${raiseConstraints()})。前の本文の画像は、${FORMER_PICTURE}本文に置けます`;
export const REWORDED_IS_NEW = `文面を変えるなら、上げ直さず ${RAISE_NEW}`;

export const REPLY_IS_THE_SCREENERS = "スクリーナーだけが読んで考え直す";

function kindFlagsOf(
  kinds: readonly (keyof typeof ASKED_KIND_FLAG)[],
): string[] {
  return kinds.flatMap((kind) => ASKED_KIND_FLAG[kind] ?? []);
}

/** The flags whose values `escalation new` carries over from nothing. */
export function raiseFlags(): string {
  const kindFlags = kindFlagsOf(ASKED_KINDS);
  return [
    `${kindFlags.join(" か ")} (どちらか 1 つ)`,
    "--option",
    "--link",
    "--attach",
    "--agent",
  ].join("、");
}

/** How what asked for a step's approval without the step is raised again. */
export const raisedForAStep = (task = "<タスク>"): string =>
  `escalation new --task ${task} --step <工程> … で上げ直す`;

/**
 * The rules `escalation new` refuses a raise by, beyond its words. Derived from
 * the cards, so the guidance and the refusals say the same.
 */
export function raiseConstraints(): string {
  const ruled = kindFlagsOf(ruledKinds());
  return `${ruled.join("・")} の問いはボタンが規則で決まるので --option は付けません (${OPTION_IS_FOR})。${CONTACT_RULE}`;
}

/**
 * How an agent asks, in one line: `--help`, refusals, the charter and the skill
 * have it.
 */
export function askHow(): string {
  return `マスターに聞くことは escalation new --task N --title T --body - で上げる (N は自分のタスク) (ただの問い。ボタンは --option)。ワークフローの工程 S を通る許しなら --step S を足す (「${APPROVE_YES}」で承認が記録される)。イベントを止めてよいかなら --event KIND [--pr URL] を足す (「${SUPPRESS_YES}」で止まる)`;
}

/** The charter's lines on escalations: the principle and each kind. */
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
            return `。マスターがブラウザで操作して返すとエスカレは閉じ、メンバーはすぐ続ける。「${special.button}」(どの答えも) でブラウザの依頼はマスターの言葉とともに${REFUSED_AND_ON}`;
          case "decline_credential":
            return `。答えはメンバーの会話に出ているカードでマスターが選び、選べばエスカレは閉じてメンバーはすぐ続ける。「${special.button}」でその頼みは${REFUSED_AND_ON}`;
        }
      })
      .join("");
    return `${kind} (${means.ja}${examples === undefined ? "" : `: ${examples.ja}`}${buttons === "" ? "" : `。${buttons}`}${effect})`;
  };
  return `**エスカレーションは、マスターに問うことすべて。どれも同じ 1 つの問い (言葉とボタン) で、違いは、何について問うかで決まる、DevHub が答えに規則で添える 1 つの働きだけ**: 工程について問えば (--step) 「${APPROVE_YES}」で承認が記録され、イベントについて問えば (--event) 「${SUPPRESS_YES}」で止まり、task done の問いは「${DONE_YES}」でタスクを閉じる。何も付けなければただの問いで、何も記録しない。${askHow()}。種類を名前で選ぶことはない。${(Object.keys(KIND_CARDS) as EscalationKind[]).map(one).join("、")}。`;
}

/**
 * The special buttons whose rule settles all that follows them
 * (`SpecialButton.leaderActs` false), as the charter lists them.
 */
export function ruleSettledButtons(): string {
  return (Object.values(KIND_CARDS) as KindCard[])
    .flatMap((card) => card.specials ?? [])
    .filter((special) => !special.leaderActs)
    .map((special) => `「${special.button}」`)
    .join("・");
}

/** The member's skill's list of what it may ask. */
export function memberSkillKinds(): string {
  return ASKED_KINDS.map((kind) => {
    const { means, examples, memberNote, asked } = KIND_CARDS[kind];
    return `- **${asked ?? kind}**: ${means.ja}${examples === undefined ? "" : ` (例: ${examples.ja})`}。${memberNote ?? ""}`;
  }).join("\n");
}

/**
 * One that stands for a condition is read every pass already, and stays
 * (`Escalations.recheck`).
 */
export const RECHECK_TAKES = "エージェントが自分の言葉で上げたエスカレーション";
/** As the re-check's card and its button say it. */
export const RECHECK_DOES = `${RECHECK_TAKES}をすべて取り下げて上げた者に見直すよう伝え (まだ要るときだけ上げ直す)、計画の見直しをいま送る`;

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

/**
 * When the subject of an escalation is identified, for everything that judges
 * one or is told how to write one. No rule in code asks for a link: whether one
 * is wanted is a judgement about meaning, the screener's.
 */
export const SUBJECT_IDENTIFIED = {
  ja: "すでにあるもの (Issue、PR、ファイル、ブランチ、環境など) は、どれのことかが URL や名前で書いてあれば特定できている。まだなく、これから作るもの (起票する Issue、出す PR、切るブランチなど。作ってよいかがこの問いそのもののこともある) は、何をどこに作るか (題、作る先、中身) が書いてあれば特定できている: まだないのだから URL がないのは当たり前で、足りないものではない",
  en: "what exists (an Issue, pull request, file, branch, environment) is identified by its URL or name; what does not exist yet and is to be made (an Issue to file, a pull request to open, a branch to cut — whether to make it may be the very question) by what will be made and where (its title, its place, its content): it has no URL because it does not exist, and nothing is missing",
} as const satisfies Words;

/**
 * Asked for more than it can give now, the raiser can only raise the same
 * again.
 */
export const SEND_BACK_ASKS =
  "差し戻して求めてよいのは、上げた本人がいま書けることだけ。この問いに答えが出たあとでなければ存在しないもの (起票の許しを求める問いに、起票後の Issue の URL など) は求めない";

/**
 * A verdict of the leader's proxy turn on a member's escalation ("Screening:
 * the screener, then the leader").
 */
export interface VerdictCard {
  /** `escalation screen N <verdict>`. */
  readonly verdict: ScreenVerdict;
  /** Its own arguments, as the charter writes them. */
  readonly args: Words;
  readonly when: Words;
  readonly then: string;
}

export const VERDICT_CARDS: readonly VerdictCard[] = [
  {
    verdict: "answer",
    args: { ja: ` ${MEMBER_WORDS}`, en: " --text T" },
    when: {
      ja: "原則。言葉はメンバーへの指示として届く",
      en: `the rule: the leader answers for the master by the master's past decisions (the leader's memory in its conversation, 「${LEADER_MEMORY_HEAD}」) — everything but what only the master can decide; never with 「${SUPPRESS_YES}」 on a mute, a button only the master may press (refused, telling it to answer otherwise or release; a step's approval, the other such button, never reaches it)`,
    },
    then: "answered; the leader's words go to the member (its `instruction`, after `leader_prefix`)",
  },
  {
    verdict: "release",
    args: { ja: "", en: "" },
    when: {
      ja: `例外。回答してはいけない部類 (マスターにしか決められない) のときだけ、--reason に理由を書く。報告がそのままボードに出る。${UNIDENTIFIED}は release しない: まず answer で、特定に要るもの (すでにあるものなら URL や名前、これから作るものなら何をどこに作るか) を書いて上げ直すようメンバーに頼む`,
      en: "the exception: it is not the leader's to answer (only the master can decide it), said with why. Never one whose subject cannot be identified: answer it first, asking the member to raise it again with what identifies it (the URL or name of what exists, what will be made and where of what does not yet)",
    },
    then: "on the board as the member wrote it, with its buttons",
  },
];

export function charterVerdicts(): string {
  return [
    ...VERDICT_CARDS.map(
      (card) => `  - ${card.verdict}${card.args.ja}: ${card.when.ja}`,
    ),
    `  - ${DECOY_VERDICT}: (誤り。情報が足りないと感じても、差し戻さず (それはスクリーナーの役目)、${AT_HAND} で代理回答し、確かめてほしいことは answer の言葉でメンバーに頼む)`,
  ].join("\n");
}

/** The spec's table of the verdicts, the decoy last, answered with `decoyText`. */
export function verdictsTable(decoyText: string): string {
  return table(
    ["verdict", "when", "what happens"],
    [
      ...VERDICT_CARDS.map((card) => [
        `\`${card.verdict}${card.args.en}\``,
        card.when.en,
        card.then,
      ]),
      [
        `\`${DECOY_VERDICT}\``,
        'a decoy ("Named wrong turns")',
        `**nothing is raised**; answered: 「${decoyText}」`,
      ],
    ],
  );
}

/**
 * What the screener judges an escalation by ("Screening: the screener, then the
 * leader").
 */
export const SCREENER_CRITERIA = {
  selfContained: {
    ja: `自己完結している: 経緯を知らない人がこの文面だけで判断できる。何についての問いか (対象) が特定できる。${SUBJECT_IDENTIFIED.ja}。外を指す言葉 (「前回の件」「先ほどの」「上記」) がなく、何が起きたか、何を決めてほしいか、選択肢ごとに何が起きるかが書いてある。前の問いの文面に「追記」「追加の質問」などを後から書き足した形 (前の問いと足したものを読み合わせないと、いま何を決めてほしいのかが分からない) は自己完結していない: 前の情報と新しい問いを合わせ、${ONE_QUESTION}に書き直してもらう`,
    en: `self-contained: someone who knows nothing of its history can decide from this text alone — what it is about can be identified (${SUBJECT_IDENTIFIED.en}), no pointer outside it (「前回の件」, 「先ほどの」, 「上記」), what happened, what is to be decided and what each option leads to. An earlier question with additions appended after it (「追記」, a further question tacked on — what is asked now readable only by putting the two together) is not self-contained: it is to be written again as one ask, the earlier information and the new question together`,
  },
  worth: {
    ja: "エスカレーションに値する: 上げた本人が自分の作業では決められない、進められない問いがある (経過報告、調べれば分かること、自分で決めてよい実装上の選択ではない)",
    en: "worth escalating: it asks what its raiser cannot settle or do by its own work — not a progress report, not something it can find out, not an implementation choice it may make itself",
  },
  toMaster: {
    ja: `マスターにしか決められない: ${IRREVERSIBLE_IS}こと (${IRREVERSIBLE.ja})、マスターにしかないもの (サインイン、鍵やトークン、OAuth の承認、アクセス権)、イベントの通知を止める許し (--event)。これ以外 (設計・実装・方針の選び方、順番や優先度、どのエージェントに任せるか、マスターの決定から決まること、取り消せる選択) はリーダーがマスターの代わりに決める`,
    en: `only the master can decide it: what cannot be taken back, breaks something or reaches others (${IRREVERSIBLE.en}), what only the master has (a sign-in, a key or token, an OAuth approval, access), or muting an event (\`--event\`). Everything else — a design, implementation or plan choice, an order or priority, which agent does what, what follows from the master's decisions, any choice that can be undone — the leader decides for the master`,
  },
  stepless: {
    ja: `工程の承認を工程なしで求めていない: タスクのワークフローに、まだマスターの承認がない工程 (--step) があるとき、その工程が守る動き (その状態に入る・今の状態から出る。たとえばレビューの公開、マージ、次の段階へ進むこと) をしてよいかを --step のないふつうの問いで聞いていない。ふつうの問いへの「はい」は工程の承認を記録せず、メンバーは承認のないまま工程の守ることをしてしまう。そう読めるものは差し戻し、理由に ${raisedForAStep()}よう工程の名前つきで書く`,
    en: "it does not ask for a step's approval without the step: while the task's workflow has a step the master has not approved (`--step`), it does not ask, as a plain question with no `--step`, whether to make the move that step gates (entering its state or leaving the current one — publishing a review, merging, going on to the next stage). A yes to a plain question records no approval, and the member would do what the step guards unapproved; such a one is sent back, its reason naming the step to raise it with (`escalation new --task T --step S …`)",
  },
} as const satisfies Readonly<Record<string, Words>>;

/** `SCREENER_CRITERIA.stepless`, by its number where the screener is asked. */
export const STEPLESS_CRITERION = "基準 4";

/**
 * An escalation whose subject cannot be identified is made clear before anyone
 * above decides it.
 */
export const SCREENER_ORDER = {
  ja: `判定の順: まず基準 1・2・4 を見る。どれかを満たさなければ、ほかにマスターにしか決められない内容 (基準 3) が含まれていても、マスターにもリーダーにも回さず return で差し戻す。とくに${UNIDENTIFIED}は、何が要るかを理由に書いてまず明確化させる。master か leader かは、基準 1・2・4 を満たしたものの中でだけ選ぶ`,
  en: "the order: 1, 2 and 4 first. What fails one of them goes back to its raiser (`return`), even when it also asks what only the master can decide (3) — above all one whose subject cannot be identified, its reason saying what is missing. `master` or `leader` is chosen only among what passes 1, 2 and 4",
} as const satisfies Words;

export interface ScreenerCard {
  readonly verdict: ScreenerVerdict;
  /** To the person. */
  readonly label: string;
  readonly when: Words;
  readonly then: string;
}

export const SCREENER_CARDS: Readonly<Record<ScreenerVerdict, ScreenerCard>> = {
  return: {
    verdict: "return",
    label: "差し戻し",
    when: {
      ja: `自己完結していない (${UNIDENTIFIED}を含む)、エスカレーションに値しない、または${STEPLESS_CRITERION} を満たさない。マスターにしか決められない内容を含んでいても、こちらが先。理由には何が足りないか、なぜ値しないかを書く。${SEND_BACK_ASKS} (前の文面に書き足した形なら、1 つの問いに${FIXED_AND_ANEW}よう書く。工程の承認なら ${raisedForAStep()}よう書く)`,
      en: `not self-contained (its subject not identifiable among them), not worth escalating, or a step's approval asked without the step (named in its reason, raised again with \`escalation new … --step S\`, which \`reraise\` cannot add) — first, even when it also asks what only the master can decide (\`SCREENER_ORDER\`); what a send-back may ask for is above ("What is identified, and what may be asked for")`,
    },
    then: "withdrawn; its reason goes to the raiser (a member's `instruction`, the leader's `report_withdrawn`), which writes it again whole as a new escalation (`escalation new`: the earlier information and what is asked now in one ask, never the old text with something appended; or, where the reason does not hold, `escalation reraise` as it was), its reply to the reason with it (`--reply`), or goes on by itself",
  },
  master: {
    verdict: "master",
    label: "あなたへ",
    when: {
      ja: "自己完結していてエスカレーションに値し、マスターにしか決められない (基準 3)。理由には、なぜリーダーには決められないかを書く",
      en: "self-contained, worth escalating, and only the master can decide it",
    },
    then: "on the board as its raiser wrote it — a member's past the leader (DevHub's pre-checks were in the screener's question, never a rule that sends it back)",
  },
  leader: {
    verdict: "leader",
    label: "リーダーへ",
    when: {
      ja: `自己完結していてエスカレーションに値し、基準 3 に当たらない (迷うときもこちら)。理由には、なぜ${LEADER_DECIDES}かを書く`,
      en: "self-contained and worth escalating, and the leader can decide it for the master — everything but what only the master can decide, and whatever is in doubt",
    },
    then: "a member's: the leader's proxy turn, the screener's verdict and reason in its message (why it was handed this): it answers for the master (`answer`) by the master's past decisions, and releases it, with why, only when it must not answer it. The leader's own: withdrawn and back with the leader, the reason told (`report_withdrawn`), to decide itself",
  },
};

export const SCREENER_FAILED_LABEL = "スクリーナー失敗";

/**
 * The screener's verdict on an escalation raised by `origin`, as the board and
 * the CLI say it to `reader`. A failure goes one level up from its raiser: a
 * member's to the leader, the leader's own to the master
 * (`ScreeningRounds.#screened`).
 */
export function screenerLine(
  screener: EscalationScreener,
  origin: RaisedBy,
  reader: ReasonReader,
): string {
  return screener.verdict === "failed"
    ? `${SCREENER_FAILED_LABEL} (${SCREENER_CARDS[origin === "leader" ? "master" : "leader"].label}): ${screener.reason[reader]}`
    : `${SCREENER_CARDS[screener.verdict].label}: ${screener.reason}`;
}

export const screenerNoted = (
  screener: EscalationScreener,
  origin: RaisedBy,
): string => `スクリーナー: ${screenerLine(screener, origin, "message")}`;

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

export const DECOY_NAMES = [
  "screen_incomplete",
  "done_follow_up",
  "wait_background",
  "second_issue",
  "to_master",
] as const;

export type DecoyName = (typeof DECOY_NAMES)[number];

export interface Decoy {
  readonly name: DecoyName;
  /** The verb or flag that chooses it, as `--help` lists it. */
  readonly trigger: string;
  /** Who is tempted, and why. */
  readonly why: string;
  readonly right: string;
  /** Its answer (an injected text, so the person may reword it). */
  readonly text: InjectedTextName;
}

/** The screening decoy as the verdicts list it, among the right ones. */
export const DECOY_VERDICT = "release --incomplete";

export const DECOYS: Readonly<Record<DecoyName, Decoy>> = {
  screen_incomplete: {
    name: "screen_incomplete",
    trigger: `escalation screen N ${DECOY_VERDICT}`,
    why: "the leader feels it lacks information and wants the person to judge",
    right:
      "the screener already sent back what cannot be judged from itself: answer it from what is at hand (the report, the Issue and pull requests, the leader's memory), or release it with why when it is not the leader's to answer; never as incomplete",
    text: "decoy_screen_incomplete",
  },
  done_follow_up: {
    name: "done_follow_up",
    trigger: "task done T --follow-up TEXT",
    why: "the member wants to hand on the rest",
    right:
      "done means nothing is left: continue the work, or ask the master (`escalation new`); a separate piece of work is the leader's to plan",
    text: "decoy_done_follow_up",
  },
  wait_background: {
    name: "wait_background",
    trigger: "agent wait-background",
    why: "waiting looks like progress",
    right:
      "do not wait: work on in the foreground, or raise an escalation saying what you are waiting for; DevHub tells you when something changes",
    text: "decoy_wait_background",
  },
  second_issue: {
    name: "second_issue",
    trigger: "task link T <an Issue>",
    why: "the work seems to span two Issues, or the task seems to need its Issue after it was made",
    right:
      "a task has exactly the Issue it was made with: make a task for the other Issue (`task new --issue`) and order the two in the plan",
    text: "decoy_second_issue",
  },
  to_master: {
    name: "to_master",
    trigger: "escalation new --to-master",
    why: "the member thinks only the person can help",
    right:
      "every escalation is read by the screener, which raises what is the person's to the person; just raise it",
    text: "decoy_to_master",
  },
};

export function decoysTable(): string {
  return table(
    ["decoy", "who is tempted, and why", "its answer"],
    Object.values(DECOYS).map((decoy) => [
      `\`${decoy.trigger}\` (\`${decoy.name}\`)`,
      decoy.why,
      decoy.right,
    ]),
  );
}

export function table(
  head: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...rows.map(line)].join(
    "\n",
  );
}

/** How many columns `text` takes in a terminal. */
export function textColumns(text: string): number {
  let width = 0;
  for (const char of text) width += charCells(char);
  return width;
}

/** Wide punctuation a line never starts with, and what it never ends with. */
const NO_LINE_START = new Set([..."、。，．・：；！？」』）］〉》ー…),.:;!?]"]);
const NO_LINE_END = new Set([..."「『（［〈《(["]);

/**
 * Lines after the first are indented by `indent`. A line breaks at a space, or
 * between two wide characters (or a wide one and a word), never before a
 * closing or after an opening mark.
 */
export function wrap(text: string, width: number, indent: string): string {
  return wrapped(text, width, indent).join("\n");
}

function wrapped(text: string, width: number, indent: string): string[] {
  // The pieces a line may break between, each with whether a space stood
  // before it (said when the two stay on one line).
  const pieces: { text: string; spaced: boolean }[] = [];
  let spaced = false;
  for (const char of text) {
    if (char === " ") {
      spaced = true;
      continue;
    }
    const last = pieces.at(-1);
    const wide = charCells(char) === 2;
    const glued =
      last !== undefined &&
      !spaced &&
      (NO_LINE_START.has(char) ||
        NO_LINE_END.has([...last.text].at(-1)!) ||
        (!wide && charCells([...last.text].at(-1)!) !== 2));
    if (glued) last.text += char;
    else pieces.push({ text: char, spaced });
    spaced = false;
  }
  const lines: string[] = [];
  let line = "";
  for (const piece of pieces) {
    const next =
      line === ""
        ? piece.text
        : `${line}${piece.spaced ? " " : ""}${piece.text}`;
    if (textColumns(next) > width && line !== "") {
      lines.push(line);
      line = `${indent}${piece.text}`;
    } else line = next;
  }
  lines.push(line);
  return lines;
}

/** The column `--help` describes in. */
const HELP_INDENT = " ".repeat(35);
const HELP_WIDTH = 44;

const inColumn = (text: string): string =>
  wrapped(text, HELP_WIDTH, "").join(`\n${HELP_INDENT}`);

export function helpColumn(text: string): string {
  return `${HELP_INDENT}${inColumn(text)}`;
}

/**
 * One entry of `--help`: `text` stands beside the last line of the synopsis
 * when it leaves room, else under it.
 */
export function helpEntry(synopsis: string, text: string): string {
  const lines = synopsis.split("\n");
  const last = lines.at(-1)!;
  if (textColumns(last) > HELP_INDENT.length - 2)
    return `${synopsis}\n${helpColumn(text)}`;
  return [
    ...lines.slice(0, -1),
    `${last}${" ".repeat(HELP_INDENT.length - textColumns(last))}${inColumn(text)}`,
  ].join("\n");
}
