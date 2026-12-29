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

import { IRREVERSIBLE } from "./irreversibleActs.js";
import type { AgentId } from "./ids.js";
import type { ScreenVerdict, RaisedBy } from "./screening.js";
import {
  ASKED_KIND_FLAG,
  ASKED_KINDS,
  KIND_CARDS,
  ruledKinds,
  type EscalationKind,
  type KindCard,
  type Words,
  SUPPRESS_YES,
  APPROVE_YES,
  DONE_YES,
} from "./escalationKinds.js";
import type { EscalationScreener, ScreenerVerdict } from "./escalations.js";
import type { InjectedTextName } from "./injectedTexts.js";
import type { ReasonReader } from "./refusal.js";
import { timeLength } from "./amounts.js";
import { TROUBLE_SCREENING_MS } from "./troubles.js";
import { charCells } from "./terminalCells.js";

export { KIND_CARDS, type KindCard, type Words };

// --- Kinds ---------------------------------------------------------------

/** The board's buttons of `kind`, as the cards say them: its own, its special button among them. */
export function kindButtons(kind: EscalationKind): readonly string[] {
  return KIND_CARDS[kind].options ?? [];
}

/**
 * What each of the two records an agent raises is, in one line: said in the
 * help, the skill and the charter, and where one `list` is mistaken for
 * the other's.
 */
export const ESCALATION_IS =
  "エスカレーション (!N) は、自分のタスクについてマスターにしか決められない問い";
/** Whom the team's names stand for is each text's own; that they are used is not. */
export const TEAM_NAMES_USED = "誰のこともこの呼び名で書く";

/** What becomes of the person's answer to a permission question, by a button or in words. */
export const PRESS_GOES_TO_THE_CLI =
  "マスターがボタンで答えれば DevHub がそのまま CLI に渡し、言葉で答えたときだけリーダーに届く";

/** What a notice of DevHub's tells an Agent, and what the Agent does about it. */
export const NOTICE_SAYS = "DevHub の通知は事実と次の一手を述べる";
export const NOTICE_ACTED_ON =
  "事実を成り立たなくする (GitHub の編集も含む) か、エスカレーションか困りごとで上げる。事実が変わらないまま番を終えない";

/** Whose word goes before everybody else's in the team. */
export const MASTER_FIRST = "マスターの言葉が何より優先する";

/** What a leader writes and only leaders read. */
export const LEADERS_TALK_UNREAD = "マスターはリーダーの会話を読まない";

/** Whose the choices are that can be taken back. */
export const DECIDE_FIRST = "取り消せることはすべて自分で決めて先に実行する";

/** What a gate does to the task it stands before, and all it does. */
export const GATE_ONLY_QUIETS = "ゲートは催促を止めるだけ";

/** When `task done` is said. */
export const DONE_WHEN = "完了は残作業がないときだけ";

/** How the work left in a worktree that holds a cleanup is settled, `task` being what the task is called. */
export const leftoversSettled = (task: string): string =>
  `残すなら担当に push させてから task cleanup ${task}、一時ファイルだけなら task cleanup ${task} --discard、どちらとも言えなければ、捨ててよいかを escalation new でマスターに聞く`;

/** When the person's re-check withdraws what is on the board (`Escalations.recheck`). */
export const RECHECKED_WHEN = "マスターが作業を再開して一括で再確認したとき";
/** When an approval has nothing left to ask, and DevHub withdraws it (`Escalations.withdrawSettled`). */
export const ASKED_PR_OVER =
  "承認を求めた PR がマージ済みかクローズ済みになったとき";

/** The way of an escalation raised with `--step` (`Screening`). */
export const STEP_GOES_STRAIGHT =
  "スクリーナーを通らず、そのままマスターのボードに出る";

/** Who reads an escalation that is raised. */
export const SCREENED = "スクリーナーが読み、マスターのものはマスターに上がる";

/** Which escalations `escalation edit` takes. */
export const EDITS_DRAFTS = "escalation edit で直せるのは下書きだけ";

/** What goes before every other escalation on the board of one task, the first before the second. */
export const GOES_FIRST = ["困りごと", "メンバーの生きた依頼"] as const;

/** What the report of `task done` says, `evidence` being how the evidence is given. */
export const doneReport = (evidence = ""): string =>
  `したこと、その証拠${evidence}、残りがないこと`;

/** Where an Agent told of no such request looks for those there are. */
export const seeItsRequests = (agentId: AgentId): string =>
  `devhub --tell agent requests ${agentId} で確かめてください。`;

/** What a leader finds at a member's escalation that is the master's after all. */
export const MASTERS_AFTER_ALL =
  "代理回答したもの・差し戻されたものが実はマスターのもの (外への影響、マスターにしかないもの)";

/** The troubles a leader closes without the master. */
export const TROUBLE_LEADER_SETTLES = "誤解・誤用か、あなたが決められること";

/** What a delivery to a forked leader ends with, before the main leader's id. */
export const FORK_MARK = "(fork。メインリーダーは";

/** Who may change an escalation's words. */
export const ONLY_ITS_RAISER_EDITS = "直せるのは上げた本人だけ";

/** What the leader's memory is headed with in its conversation, and is called by. */
export const LEADER_MEMORY_HEAD = "■ リーダーの記憶";

/** Who writes its lines, and how a leader mends one. */
export const LEADER_MEMORY_MENDED =
  '行は DevHub がマスターの答えから足し、マスターが Orchestrator の画面で直す。あなたも devhub --tell memory show で番号つきで読み、memory edit N --text "<書き直した 1 行>" で直し、memory forget N で消せる (マスターに言われたとき、マスターの新しい答えと食い違う行に気づいたとき)';

/** What a leader answers for the master from. */
export const AT_HAND = `手元のもの (本文、Issue と PR、「${LEADER_MEMORY_HEAD}」)`;

/** The words a leader's answer sends the member, as they are written in it. */
export const MEMBER_WORDS = '--text "<メンバーへの言葉>"';

/** Why the leader judges so, as it is written. */
export const FOR_WHY = '--reason "<理由>"';

/** The arguments of a leader's proxy answer, as every text that sends one to it spells them. */
export const PROXY_ANSWER = `answer ${MEMBER_WORDS} ${FOR_WHY}`;

/** The same of its release to the board. */
export const PROXY_RELEASE = `release ${FOR_WHY}`;

/** Who answers what is on the board. */
export const BOARD_IS_THE_MASTERS =
  "ボードに出たものに答えるのはマスターだけです。";

/** The arguments that send an escalation's words back to its raiser, in the leader's proxy answer. */
export const FIX_AND_RAISE_ANEW =
  'answer --text "<直すべき点。直して escalation new で新しく上げ直すこと>"';

/** What becomes of words nobody could judge by, so a leader never sends one back for them. */
export const UNCLEAR_IS_SENT_BACK =
  "文面だけで判断できないものはスクリーナーが差し戻しています。";

/** What an Agent raises a trouble about. */
export const TROUBLE_CASES = [
  "行き詰まった",
  "動かない",
  "断られた",
  "通知や断りが不適当で何もできない",
] as const;

/** One case of the last of them, where the cases are listed for an Agent. */
export const TROUBLE_EXAMPLE = "例: CI がとても長く、待ちが誤りと判定された";

export const TROUBLE_IS = `困りごと (trouble N) は、${TROUBLE_CASES.join("・")}という知らせ`;
/** The title a member raises its plan under before a large change, for the leader to agree to. */
export const PLAN_FIRST_TITLE = "方針: …";
/** What a leader's answer to it begins with where it agrees. */
export const PLAN_AGREED = "LGTM";

/** When an Agent raises one. */
export const TROUBLE_WHEN = TROUBLE_CASES.map((one) => `${one}とき`).join("・");
/** What a trouble does to the task it is raised on: nothing, or with `--blocking` this. */
export const TROUBLE_APART = "既定では別タスクに置かれ、作業は止まらない";
export const TROUBLE_BLOCKS = "マスターが扱うまでタスクが止まる";
/** What a blocking trouble does to the escalation its task had on the board. */
export const TROUBLE_TAKES_OVER =
  "出ていたエスカレーションはタスクの下書きに戻り、困りごとが片付くとまた出る";
/** How the work goes on once a way round a blocking trouble is found. */
export const TROUBLE_SEPARATED =
  "回避する道が見つかったら trouble separate N --reason …";
/** Who may better a trouble's words. */
export const TROUBLE_REWORDED =
  "文言は誰でも trouble edit N … で直せる (元の文言も残る)";
/** Where neither of the two records is listed. */
export const LISTED_APART = "互いの list には出ない";
/** The command that raises a trouble, `task` being the argument of `--task`. */
export const raiseTrouble = (task: string): string =>
  `devhub --tell trouble new --title "<題>" --body - --task ${task}`;
/** What an Agent leaves alone, whatever is wrong with it. */
export const DEVHUB_LEFT_ALONE = "DevHub を自分で変えない";
/** The troubles a leader hands on to the master. */
export const TROUBLE_IS_REAL = "通知や断りが本当に不適当・DevHub の誤り";
/** How a trouble an Agent raises reaches the master (`Troubles.fileTrouble`). */
export const TROUBLE_CHECKED = `上げるとすぐ出て、下書きはない。マスターに知らせる前にリーダーが確かめ、誤解ならやり方を伝えて閉じ、本当の問題ならマスターに知らせる (聞けるリーダーがいなければすぐに、${timeLength(TROUBLE_SCREENING_MS)}で済まなければそのまま知らせる)`;
/**
 * The bound on applying the master's answer to other open escalations
 * (the leader's `answered_next`, the charter): what only the master may
 * judge is never answered for them, however alike it looks.
 */
export const NO_PROXY_FOR_MASTERS_OWN =
  "ただし、マスターしか判断してはいけないとされている内容は、同じに見えても代理回答しないでください";
/** What a leader does with the other open escalations the master's answer to `id` settles too. */
export const settlesOthers = (id: string): string =>
  `同じ理由で決まるほかの開いているエスカレーション (devhub --tell escalation list) も同じ番で片付ける: 代理判断待ちなら devhub --tell escalation screen N answer ${MEMBER_WORDS} --reason "${id} のマスターの答えと同じ理由"、前提がなくなったものは devhub --tell escalation withdraw N --note "<なぜ>"。${NO_PROXY_FOR_MASTERS_OWN}`;
/**
 * Who names the contact (`--agent`), in one line: the rule
 * `Escalations.#checkContact` refuses by. On a task with agents,
 * an agent's raise names the one the question is from — the leader's too;
 * a member's is itself unless it names another; one raised by no agent
 * (the person's terminal) may name none.
 */
export const CONTACT_RULE =
  "タスクにエージェントがいれば、エージェントが上げるときは --agent <そのタスクのエージェント> で問いの元 (答えの届くエージェント) を名指します。リーダーが上げるときも要ります (メンバーが上げるときは、名指さなければ自分です)";

/**
 * How changed words are raised, in the words the raiser reads: a new
 * escalation (`escalation new`), never the old one reworded — `escalation
 * reraise` raises a withdrawn one again as it was. It stands
 * on its own: what is still needed restated
 * whole, the earlier information and what is asked now in one ask, never
 * the earlier text with something appended; and nothing is carried, so
 * what the old one named is named again. Said wherever the raiser is told
 * how to go on (`howToReword`, the sent-back and withdrawn notices, the
 * skill, the charter, `escalation reraise`'s help and refusals) and judged
 * by the screener (`SCREENER_CRITERIA.selfContained`). The flags to name
 * again come with the rules `escalation new` refuses by
 * (`raiseConstraints`), so following it is refused for nothing.
 *
 */
export const RAISE_NEW = `escalation new で新しいエスカレーションとして上げてください。前の文面に書き足すのではなく、前の情報と新しく分かったこと・聞きたいことを合わせて、いま確認したいことを 1 つの問いとして題 (--title) と本文 (--body -) を書きます。何も引き継がれないので、要るものは付け直します (${raiseFlags()}。${raiseConstraints()})。前の本文の画像は、escalation show <id> --body に出るパスのまま本文に置けます`;

/**
 * How an escalation the screener sent back goes up again, its raiser's reply
 * with it: the words as they were where the reason does not hold, or new ones.
 * Said by the notice of the return (`sent_back`) and by every refusal.
 */
export function sentBackWays(id: string): string {
  return `理由が当たらないなら (例: マスターに必ず確認するよう指示されている)、文面はそのままで escalation reraise ${id} --reply "<なぜマスターが要るか>" と返事を付けて上げ直します。スクリーナーは返事を読んで考え直します。理由が当たるなら書き直し、--returned ${id} --reply "<何を直したか>" も付けて、${RAISE_NEW}。返事はスクリーナーだけが読み、マスターには見えません: 判断に要ることは本文に書きます。`;
}

/** The flags `escalation new` carries over from nothing, as `RAISE_NEW` lists them. */
function raiseFlags(): string {
  const kindFlags = ASKED_KINDS.flatMap((kind) => ASKED_KIND_FLAG[kind] ?? []);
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

/** What the screener is, to whom it reads for. */
const SCREENER_IS =
  "経緯もトランスクリプトも知らず、文面だけを読む新しいセッション";

/**
 * The rules `escalation new` refuses a raise by, beyond its words, said
 * where a raiser is told to raise again (`RAISE_NEW`): a kind with buttons
 * of its own takes no `--option` (`optionsProblem`), and the contact rule
 * (`CONTACT_RULE`). Derived from the cards, so the guidance and the
 * refusals say the same.
 */
export function raiseConstraints(): string {
  const ruled = ruledKinds().flatMap((kind) => ASKED_KIND_FLAG[kind] ?? []);
  return `${ruled.join("・")} の問いはボタンが規則で決まるので --option は付けません (--option はただの問いのボタン)。${CONTACT_RULE}`;
}

/**
 * How an agent asks, in one line (`--help`, refusals, the charter, the
 * skill): a plain question needs nothing more; a step's approval names the
 * step; muting an event names the event.
 */
export function askHow(): string {
  return `マスターに聞くことは escalation new --task N --title T --body - で上げる (N は自分のタスク) (ただの問い。ボタンは --option)。ワークフローの工程 S を通る許しなら --step S を足す (「${APPROVE_YES}」で承認が記録される)。イベントを止めてよいかなら --event KIND [--pr URL] を足す (「${SUPPRESS_YES}」で止まる)`;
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
          case "decline_credential":
            return `。答えはメンバーの会話に出ているカードでマスターが選び、選べばエスカレは閉じてメンバーはすぐ続ける。「${special.button}」でその頼みは断られ、メンバーはすぐ続ける`;
        }
      })
      .join("");
    return `${kind} (${means.ja}${examples === undefined ? "" : `: ${examples.ja}`}${buttons === "" ? "" : `。${buttons}`}${effect})`;
  };
  return `**エスカレーションは、マスターに問うことすべて。どれも同じ 1 つの問い (言葉とボタン) で、答えはリーダーに届く (メンバーの問いへのただの承認や選択はそのままメンバーに届き、DevHub の規則がその先まで済ませるボタンを言葉なしで押しただけの答え — ${ruleSettledButtons()} — は届かない)。違いは、何について問うかで決まる、DevHub が答えに規則で添える 1 つの働きだけ**: 工程について問えば (--step) 「${APPROVE_YES}」で承認が記録され、イベントについて問えば (--event) 「${SUPPRESS_YES}」で止まり、task done の問いは「${DONE_YES}」でタスクを閉じる。何も付けなければただの問いで、何も記録しない。${askHow()}。種類を名前で選ぶことはない (マスターの一括再確認は、${RECHECK_TAKES}を取り下げる。${TROUBLE_CASES.map((one) => `${one}こと`).join("・")}はエスカレーションではなく困りごと (devhub --tell trouble new …))。${(Object.keys(KIND_CARDS) as EscalationKind[]).map(one).join("、")}。`;
}

/**
 * The special buttons whose rule settles all that follows them
 * (`SpecialButton.leaderActs` false), as the charter lists them: pressed
 * alone, they reach no leader (`toLeader`).
 */
export function ruleSettledButtons(): string {
  return (Object.values(KIND_CARDS) as KindCard[])
    .flatMap((card) => card.specials ?? [])
    .filter((special) => !special.leaderActs)
    .map((special) => `「${special.button}」`)
    .join("・");
}

/** The member's skill's list of what it may ask (Japanese Markdown). */
export function memberSkillKinds(): string {
  return ASKED_KINDS.map((kind) => {
    const { means, examples, memberNote, asked } = KIND_CARDS[kind];
    return `- **${asked ?? kind}**: ${means.ja}${examples === undefined ? "" : ` (例: ${examples.ja})`}。${memberNote ?? ""}`;
  }).join("\n");
}

/**
 * What the person's re-check withdraws (`Escalations.recheck`): one that
 * stands for a condition is read every pass already, and stays.
 */
export const RECHECK_TAKES = "エージェントが自分の言葉で上げたエスカレーション";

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

// --- What an escalation is about -------------------------------------------

/**
 * When the subject of an escalation is identified: written once here, read
 * by everything that judges one or is told how to write one (the screener's
 * criteria and verdicts, the leader's release, the charter, the member's
 * skill, the spec). A URL is asked of what exists. What does not exist yet
 * — an Issue to be filed, a pull request to be opened, and whether to make
 * it may be the very question — has none, and is identified by what it
 * will be. No rule in code asks for a link: whether one is wanted is a
 * judgement about meaning, the screener's.
 */
export const SUBJECT_IDENTIFIED = {
  ja: "すでにあるもの (Issue、PR、ファイル、ブランチ、環境など) は、どれのことかが URL や名前で書いてあれば特定できている。まだなく、これから作るもの (起票する Issue、出す PR、切るブランチなど。作ってよいかがこの問いそのもののこともある) は、何をどこに作るか (題、作る先、中身) が書いてあれば特定できている: まだないのだから URL がないのは当たり前で、足りないものではない",
  en: "what exists (an Issue, pull request, file, branch, environment) is identified by its URL or name; what does not exist yet and is to be made (an Issue to file, a pull request to open, a branch to cut — whether to make it may be the very question) by what will be made and where (its title, its place, its content): it has no URL because it does not exist, and nothing is missing",
} as const satisfies Words;

/**
 * What whoever sends an escalation back may ask its raiser for: only what
 * the raiser can give now. Asked for more, the raiser can only raise the
 * same again.
 */
export const SEND_BACK_ASKS = {
  ja: "差し戻して求めてよいのは、上げた本人がいま書けることだけ。この問いに答えが出たあとでなければ存在しないもの (起票の許しを求める問いに、起票後の Issue の URL など) は求めない",
  en: "a send-back asks only for what its raiser can write now, never for what exists only once this question is answered (the URL of the Issue whose filing is being asked about)",
} as const satisfies Words;

// --- Verdicts ------------------------------------------------------------

/**
 * A verdict of the leader's proxy turn on a member's escalation ("Screening:
 * the screener, then the leader"). The screener already sent back what
 * cannot be judged from itself, so the leader answers for the master as a
 * rule and releases only what it must not answer.
 */
export interface VerdictCard {
  /** `escalation screen N <verdict>`. */
  readonly verdict: ScreenVerdict;
  /** Its own arguments, as the charter writes them. */
  readonly args: Words;
  /** When the leader chooses it. */
  readonly when: Words;
  /** What happens (the spec's table). */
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
      ja: "例外。回答してはいけない部類 (マスターにしか決められない) のときだけ、--reason に理由を書く。報告がそのままボードに出る。対象が特定できないものは release しない: まず answer で、特定に要るもの (すでにあるものなら URL や名前、これから作るものなら何をどこに作るか) を書いて上げ直すようメンバーに頼む",
      en: "the exception: it is not the leader's to answer (only the master can decide it), said with why. Never one whose subject cannot be identified: answer it first, asking the member to raise it again with what identifies it (the URL or name of what exists, what will be made and where of what does not yet)",
    },
    then: "on the board as the member wrote it, with its buttons",
  },
];

/** The charter's lines on the verdicts, the decoy among them (Japanese). */
export function charterVerdicts(): string {
  return [
    ...VERDICT_CARDS.map(
      (card) => `  - ${card.verdict}${card.args.ja}: ${card.when.ja}`,
    ),
    `  - ${DECOY_VERDICT}: (誤り。情報が足りないと感じても差し戻さない (それはスクリーナーの役目)。${AT_HAND} で代理回答し、確かめてほしいことは answer の言葉でメンバーに頼む)`,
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

// --- The screener ----------------------------------------------------------

/**
 * What the screener judges a member's escalation by ("Screening: the
 * screener, then the leader"): written once here, read by its prompt
 * (`model/screener.ts`), the leader's charter, the member's skill and the
 * spec. It sees only the escalation's own text — no history, no
 * transcript — so "can it be decided from this alone" is judged by
 * something that knows nothing else.
 */
/** What only the master can decide, and what the leader decides for them. */
const MASTERS_ALONE = `取り消せない・壊す・外に届くこと (${IRREVERSIBLE.ja})、マスターにしかないもの (サインイン、鍵やトークン、OAuth の承認、アクセス権)、イベントの通知を止める許し (--event)。これ以外 (設計・実装・方針の選び方、順番や優先度、どのエージェントに任せるか、マスターの決定から決まること、取り消せる選択) はリーダーがマスターの代わりに決める`;

export const SCREENER_CRITERIA = {
  selfContained: {
    ja: `自己完結している: 経緯を知らない人がこの文面だけで判断できる。何についての問いか (対象) が特定できる。${SUBJECT_IDENTIFIED.ja}。外を指す言葉 (「前回の件」「先ほどの」「上記」) がなく、何が起きたか、何を決めてほしいか、選択肢ごとに何が起きるかが書いてある。前の問いの文面に「追記」「追加の質問」などを後から書き足した形 (前の問いと足したものを読み合わせないと、いま何を決めてほしいのかが分からない) は自己完結していない: 前の情報と新しい問いを合わせ、いま確認したいことを 1 つの問いに書き直してもらう`,
    en: `self-contained: someone who knows nothing of its history can decide from this text alone — what it is about can be identified (${SUBJECT_IDENTIFIED.en}), no pointer outside it (「前回の件」, 「先ほどの」, 「上記」), what happened, what is to be decided and what each option leads to. An earlier question with additions appended after it (「追記」, a further question tacked on — what is asked now readable only by putting the two together) is not self-contained: it is to be written again as one ask, the earlier information and the new question together`,
  },
  worth: {
    ja: "エスカレーションに値する: 上げた本人が自分の作業では決められない、進められない問いがある (経過報告、調べれば分かること、自分で決めてよい実装上の選択ではない)",
    en: "worth escalating: it asks what its raiser cannot settle or do by its own work — not a progress report, not something it can find out, not an implementation choice it may make itself",
  },
  toMaster: {
    ja: `マスターにしか決められない: ${MASTERS_ALONE}`,
    en: `only the master can decide it: what cannot be taken back, breaks something or reaches others (${IRREVERSIBLE.en}), what only the master has (a sign-in, a key or token, an OAuth approval, access), or muting an event (\`--event\`). Everything else — a design, implementation or plan choice, an order or priority, which agent does what, what follows from the master's decisions, any choice that can be undone — the leader decides for the master`,
  },
  stepless: {
    ja: `工程の承認を工程なしで求めていない: タスクのワークフローに、まだマスターの承認がない工程 (--step) があるとき、その工程が守る動き (その状態に入る・今の状態から出る。たとえばレビューの公開、マージ、次の段階へ進むこと) をしてよいかを --step のないふつうの問いで聞いていない。ふつうの問いへの「はい」は工程の承認を記録せず、メンバーは承認のないまま工程の守ることをしてしまう。そう読めるものは差し戻し、理由に ${raisedForAStep()}よう工程の名前つきで書く`,
    en: "it does not ask for a step's approval without the step: while the task's workflow has a step the master has not approved (`--step`), it does not ask, as a plain question with no `--step`, whether to make the move that step gates (entering its state or leaving the current one — publishing a review, merging, going on to the next stage). A yes to a plain question records no approval, and the member would do what the step guards unapproved; such a one is sent back, its reason naming the step to raise it with (`escalation new --task T --step S …`)",
  },
} as const satisfies Readonly<Record<string, Words>>;

/** What the screener is asked `SCREENER_CRITERIA.stepless` as, by its number there. */
export const STEPLESS_CRITERION = "基準 4";

/**
 * The order the screener's criteria are judged in:
 * what fails 1, 2 or 4 goes back to its
 * raiser first, even when what it asks would be the master's (3) — an
 * escalation whose subject cannot be identified is made clear before
 * anyone above decides it. `master` and `leader` are chosen only among
 * what passes 1, 2 and 4. Read by the screener's prompt, the charter, the
 * member's skill and the spec.
 */
export const SCREENER_ORDER = {
  ja: "判定の順: まず基準 1・2・4 を見る。どれかを満たさなければ、ほかにマスターにしか決められない内容 (基準 3) が含まれていても、マスターにもリーダーにも回さず return で差し戻す。とくに対象が特定できないものは、何が要るかを理由に書いてまず明確化させる。master か leader かは、基準 1・2・4 を満たしたものの中でだけ選ぶ",
  en: "the order: 1, 2 and 4 first. What fails one of them goes back to its raiser (`return`), even when it also asks what only the master can decide (3) — above all one whose subject cannot be identified, its reason saying what is missing. `master` or `leader` is chosen only among what passes 1, 2 and 4",
} as const satisfies Words;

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
      ja: `自己完結していない (対象が特定できないものを含む)、エスカレーションに値しない、または工程の承認を工程なしで求めている (${STEPLESS_CRITERION})。マスターにしか決められない内容を含んでいても、こちらが先。理由には何が足りないか、なぜ値しないかを書く。${SEND_BACK_ASKS.ja} (前の文面に書き足した形なら、1 つの問いとして書き直し escalation new で新しく上げるよう書く。工程の承認なら ${raisedForAStep()}よう書く)`,
      en: `not self-contained (its subject not identifiable among them), not worth escalating, or a step's approval asked without the step (named in its reason, raised again with \`escalation new … --step S\`, which \`reraise\` cannot add) — first, even when it also asks what only the master can decide (\`SCREENER_ORDER\`); ${SEND_BACK_ASKS.en}`,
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
      ja: "自己完結していてエスカレーションに値し、リーダーがマスターの代わりに決められる (マスターにしか決められないもの以外はすべて。迷うときもこちら)。理由には、なぜリーダーが決められるかを書く",
      en: "self-contained and worth escalating, and the leader can decide it for the master — everything but what only the master can decide, and whatever is in doubt",
    },
    then: "a member's: the leader's proxy turn, the screener's verdict and reason in its message (why it was handed this): it answers for the master (`answer`) by the master's past decisions, and releases it, with why, only when it must not answer it. The leader's own: withdrawn and back with the leader, the reason told (`report_withdrawn`), to decide itself",
  },
};

/** How a screening that gave no verdict is named, to the person. */
export const SCREENER_FAILED_LABEL = "スクリーナー失敗";

/**
 * The screener's verdict on an escalation raised by `origin`, as the board
 * and the CLI say it to `reader`: its label and reason. A failure goes one level up
 * from its raiser: a member's to the leader, the leader's own to the
 * master (`Screening.#screened`).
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

/**
 * The charter's lines on what the screener does before the leader
 * (Japanese): only what the leader needs to know of it — what it already
 * sent back, and what only the master can decide (what release is for).
 */
export function charterScreener(): string {
  return `**エスカレーションは 1 段上がるごとにスクリーナーが読む** (${SCREENER_IS}。メンバー → スクリーナー → あなた、あなた → スクリーナー → マスター): メンバーのものは、文面だけで判断できないもの (対象が特定できないものを含む)・上げるに値しないものを、マスターにしか決められない内容を含んでいても先にメンバーに差し戻し、残りのうちマスターにしか決められないものはマスターへ、ほかはあなたへ回す (${SCREENER_FAILED_LABEL}のときもあなたへ)。あなた自身が上げたもの (エージェントの外から上がったものも) も同じ基準で読み、差し戻すものとあなたが決められるものはあなたに返し (取り下げて理由を伝える)、マスターにしか決められないものだけをボードに出す (${SCREENER_FAILED_LABEL}のときはそのまま出す)。マスターにしか決められないのは、${MASTERS_ALONE}。**--step 付きの工程の承認だけは${STEP_GOES_STRAIGHT}**。あなたに回った --step のない問いが、まだ承認のない工程 (事前確認に出る) が守る動きをしてよいかを聞いているなら、「はい」と代理回答しない: 工程の承認は記録されず、メンバーが承認のないまま進んでしまう。answer で、${raisedForAStep()}よう伝える。`;
}

/** The member skill's lines on the flow (Japanese Markdown). */
export function memberSkillScreener(): string {
  const { selfContained, worth, toMaster } = SCREENER_CRITERIA;
  return [
    `上げたエスカレーションは、まずスクリーナー (${SCREENER_IS}) が読む。次の 2 つを満たさなければ、マスターにしか決められない内容を含んでいても先に、理由をつけてあなたに差し戻す:`,
    `- ${selfContained.ja}。`,
    `- ${worth.ja}。`,
    `マスターに上がるのは次に当たるものだけ: ${toMaster.ja}。`,
    `工程の承認 (--step) は${STEP_GOES_STRAIGHT}。工程が守る動き (状態を進める、レビューを公開する、マージする等) をしてよいかを聞くときは、マスターに事前に「よい」と言われていても、必ず --step <工程> を付けて上げる: --step のない問いは差し戻される。`,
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
  /** Who is tempted, and why. */
  readonly why: string;
  /** The right move instead. */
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

/** The spec's table of the decoys ("Named wrong turns"). */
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

// --- Rendering -------------------------------------------------------------

/** A Markdown table. */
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
 * `text` wrapped at `width` columns, lines after the first indented by
 * `indent`: a line breaks at a space, or between two wide characters (or
 * a wide one and a word), never before a closing or after an opening
 * mark. ASCII text breaks at its spaces alone.
 */
export function wrap(text: string, width: number, indent: string): string {
  return wrapped(text, width, indent).join("\n");
}

/** The lines `wrap` makes. */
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

/** The column `--help` describes in: 35 columns in, 44 wide. */
const HELP_INDENT = " ".repeat(35);
const HELP_WIDTH = 44;

/** `text` as a description in `--help`: wrapped in its column. */
export function helpColumn(text: string): string {
  return `${HELP_INDENT}${wrapped(text, HELP_WIDTH, "").join(`\n${HELP_INDENT}`)}`;
}

/**
 * One entry of `--help`: its synopsis (each line as it is printed), then
 * `text` in the description column — beside the last synopsis line when
 * it leaves room, else under it.
 */
export function helpEntry(synopsis: string, text: string): string {
  const lines = synopsis.split("\n");
  const last = lines.at(-1)!;
  if (textColumns(last) > HELP_INDENT.length - 2)
    return `${synopsis}\n${helpColumn(text)}`;
  return [
    ...lines.slice(0, -1),
    `${last}${" ".repeat(HELP_INDENT.length - textColumns(last))}${wrapped(text, HELP_WIDTH, "").join(`\n${HELP_INDENT}`)}`,
  ].join("\n");
}
