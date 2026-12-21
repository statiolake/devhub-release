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
  ASKED_KIND_FLAG,
  ASKED_KINDS,
  KIND_CARDS,
  ruledKinds,
  type EscalationKind,
  type EscalationOrigin,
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
  "エスカレーション (!N) は、自分のタスクについてマスターにしか決められない問い";
export const TROUBLE_IS =
  "困りごと (trouble N) は、行き詰まった・動かない・断られた・通知や断りが不適当で何もできないという知らせ";
/**
 * The bound on applying the master's answer to other open escalations
 * (the leader's `answered_next`, the charter): what only the master may
 * judge is never answered for them, however alike it looks
 * (statiolake/project-items#372).
 */
export const NO_PROXY_FOR_MASTERS_OWN =
  "ただし、マスターしか判断してはいけないとされている内容は、同じに見えても代理回答しないでください";
/**
 * Who names the contact (`--agent`), in one line: the rule
 * `OrchestratorService.#checkContact` refuses by. On a task with agents,
 * an agent's raise names the one the question is from — the leader's too;
 * a member's is itself unless it names another; one raised by no agent
 * (the person's terminal) may name none.
 */
export const CONTACT_RULE =
  "タスクにエージェントがいれば、エージェントが上げるときは --agent <そのタスクのエージェント> で問いの元 (答えの届くエージェント) を名指します。リーダーが上げるときも要ります (メンバーが上げるときは、名指さなければ自分です)";

/**
 * How changed words are raised, in the words the raiser reads: a new
 * escalation (`escalation new`), never the old one reworded — `escalation
 * reraise` raises a withdrawn one again as it was (the owner: 「reraiseで
 * 本文が変わるの変では。それって別のescalationとして出せばいい」). It stands
 * on its own (statiolake/project-items#345): what is still needed restated
 * whole, the earlier information and what is asked now in one ask, never
 * the earlier text with something appended; and nothing is carried, so
 * what the old one named is named again. Said wherever the raiser is told
 * how to go on (`howToReword`, the sent-back and withdrawn notices, the
 * skill, the charter, `escalation reraise`'s help and refusals) and judged
 * by the screener (`SCREENER_CRITERIA.selfContained`). The flags to name
 * again come with the rules `escalation new` refuses by
 * (`raiseConstraints`), so following it is refused for nothing
 * (statiolake/project-items#387).
 */
export const RAISE_NEW = `escalation new で新しいエスカレーションとして上げてください。前の文面に書き足すのではなく、前の情報と新しく分かったこと・聞きたいことを合わせて、いま確認したいことを 1 つの問いとして題 (--title) と本文 (--body -) を書きます。何も引き継がれないので、要るものは付け直します (${raiseFlags()}。${raiseConstraints()})。本文にはスクリーンショット (--attach shot.png=説明 で添付し ![説明](shot.png) で置く。前の画像は escalation show <id> --body に出るパスのままでもよい) か図のコードブロックを置きます`;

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
  return "マスターに聞くことは escalation new --task N --title T --body - で上げる (N は自分のタスク) (ただの問い。ボタンは --option)。ワークフローの工程 S を通る許しなら --step S を足す (「すすめてよい」で承認が記録される)。イベントを止めてよいかなら --event KIND [--pr URL] を足す (「通知を止めてよい」で止まる)";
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
  return `**エスカレーションは、マスターに問うことすべて。どれも同じ 1 つの問い (言葉とボタン) で、答えはリーダーに届く (DevHub の規則がその先まで済ませるボタンを言葉なしで押しただけの答え — ${ruleSettledButtons()} — は届かない)。違いは、何について問うかで決まる、DevHub が答えに規則で添える 1 つの働きだけ**: 工程について問えば (--step) 「すすめてよい」で承認が記録され、イベントについて問えば (--event) 「通知を止めてよい」で止まり、task done の問いは「完了」でタスクを閉じる。何も付けなければただの問いで、何も記録しない。${askHow()}。種類を名前で選ぶことはない (マスターの一括再確認はどの種類も取り下げる。困ったこと・断られたこと・通知や断りが不適当で何もできないことはエスカレーションではなく困りごと (devhub --tell trouble new))。${(Object.keys(KIND_CARDS) as EscalationKind[]).map(one).join("、")}。`;
}

/**
 * The special buttons whose rule settles all that follows them
 * (`SpecialButton.leaderActs` false), as the charter lists them: pressed
 * alone, they reach no leader (`toLeader`, statiolake/project-items#376).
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

/**
 * A verdict of the leader's proxy turn on a member's escalation ("Screening:
 * the screener, then the leader"). The screener already sent back what
 * cannot be judged from itself, so the leader answers for the master as a
 * rule and releases only what it must not answer.
 */
export interface VerdictCard {
  /** `escalation screen N <verdict>`. */
  readonly verdict: "answer" | "release";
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
    args: { ja: ' --text "<メンバーへの言葉>"', en: " --text T" },
    when: {
      ja: "原則。言葉はメンバーへの指示として届く",
      en: "the rule: the leader answers for the master by the master's past decisions (the leader's memory in its conversation, 「■ リーダーの記憶」) — everything but what only the master can decide; never with 「通知を止めてよい」 on a mute, a button only the master may press (refused, telling it to answer otherwise or release; a step's approval, the other such button, never reaches it)",
    },
    then: "answered; the leader's words go to the member (its `instruction`, 「リーダーより: …」)",
  },
  {
    verdict: "release",
    args: { ja: "", en: "" },
    when: {
      ja: "例外。回答してはいけない部類 (マスターにしか決められない) のときだけ、--reason に理由を書く。報告がそのままボードに出る。対象 (Issue、PR、ファイルなど) が特定できないものは release しない: まず answer で、特定に要るもの (URL など) を書いて上げ直すようメンバーに頼む",
      en: "the exception: it is not the leader's to answer (only the master can decide it), said with why. Never one whose subject cannot be identified: answer it first, asking the member to raise it again with what identifies it (the URL)",
    },
    then: "on the board as the member wrote it, with its buttons",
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
    ja: "自己完結している: 経緯を知らない人がこの文面だけで判断できる。何についての問いか (対象の Issue、PR、ファイル、ブランチ、環境など) が特定できる。外を指す言葉 (「前回の件」「先ほどの」「上記」) がなく、Issue や PR は URL で書かれ、何が起きたか、何を決めてほしいか、選択肢ごとに何が起きるかが書いてある。前の問いの文面に「追記」「追加の質問」などを後から書き足した形 (前の問いと足したものを読み合わせないと、いま何を決めてほしいのかが分からない) は自己完結していない: 前の情報と新しい問いを合わせ、いま確認したいことを 1 つの問いに書き直してもらう",
    en: "self-contained: someone who knows nothing of its history can decide from this text alone — what it is about (the Issue, pull request, file, branch or environment) can be identified, no pointer outside it (「前回の件」, 「先ほどの」, 「上記」), every Issue or pull request as its URL, what happened, what is to be decided and what each option leads to. An earlier question with additions appended after it (「追記」, a further question tacked on — what is asked now readable only by putting the two together) is not self-contained: it is to be written again as one ask, the earlier information and the new question together",
  },
  worth: {
    ja: "エスカレーションに値する: 上げた本人が自分の作業では決められない、進められない問いがある (経過報告、調べれば分かること、自分で決めてよい実装上の選択ではない)",
    en: "worth escalating: it asks what its raiser cannot settle or do by its own work — not a progress report, not something it can find out, not an implementation choice it may make itself",
  },
  toMaster: {
    ja: "マスターにしか決められない: 取り消せない外への作用 (本番への apply、マージ、リリース、デプロイ、削除、誰かへの連絡、お金)、マスターにしかないもの (サインイン、鍵やトークン、OAuth の承認、アクセス権)、イベントの通知を止める許し (--event)。これ以外 (設計・実装・方針の選び方、順番や優先度、どのエージェントに任せるか、マスターの決定から決まること、取り消せる選択) はリーダーがマスターの代わりに決める",
    en: "only the master can decide it: an irreversible effect outside (a production apply, a merge, release, deploy, deletion, a message to someone, money), what only the master has (a sign-in, a key or token, an OAuth approval, access), or muting an event (`--event`). Everything else — a design, implementation or plan choice, an order or priority, which agent does what, what follows from the master's decisions, any choice that can be undone — the leader decides for the master",
  },
  stepless: {
    ja: "工程の承認を工程なしで求めていない: タスクのワークフローに、まだマスターの承認がない工程 (--step) があるとき、その工程が守る動き (その状態に入る・今の状態から出る。たとえばレビューの公開、マージ、次の段階へ進むこと) をしてよいかを --step のないふつうの問いで聞いていない。ふつうの問いへの「はい」は工程の承認を記録せず、メンバーは承認のないまま工程の守ることをしてしまう。そう読めるものは差し戻し、理由に escalation new --task <タスク> --step <工程> で上げ直すよう工程の名前つきで書く",
    en: "it does not ask for a step's approval without the step: while the task's workflow has a step the master has not approved (`--step`), it does not ask, as a plain question with no `--step`, whether to make the move that step gates (entering its state or leaving the current one — publishing a review, merging, going on to the next stage). A yes to a plain question records no approval, and the member would do what the step guards unapproved; such a one is sent back, its reason naming the step to raise it with (`escalation new --task T --step S`)",
  },
} as const satisfies Readonly<Record<string, Words>>;

/**
 * The order the screener's criteria are judged in
 * (statiolake/project-items#362): what fails 1, 2 or 4 goes back to its
 * raiser first, even when what it asks would be the master's (3) — an
 * escalation whose subject cannot be identified is made clear before
 * anyone above decides it. `master` and `leader` are chosen only among
 * what passes 1, 2 and 4. Read by the screener's prompt, the charter, the
 * member's skill and the spec.
 */
export const SCREENER_ORDER = {
  ja: "判定の順: まず基準 1・2・4 を見る。どれかを満たさなければ、ほかにマスターにしか決められない内容 (基準 3) が含まれていても、マスターにもリーダーにも回さず return で差し戻す。とくに対象 (Issue、PR、ファイル、ブランチ、環境など) が特定できない (URL や名前がない) ものは、何が要るかを理由に書いてまず明確化させる。master か leader かは、基準 1・2・4 を満たしたものの中でだけ選ぶ",
  en: "the order: 1, 2 and 4 first. What fails one of them goes back to its raiser (`return`), even when it also asks what only the master can decide (3) — above all one whose subject (an Issue, pull request, file, branch or environment) cannot be identified, its reason saying what is missing. `master` or `leader` is chosen only among what passes 1, 2 and 4",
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
      ja: "自己完結していない (対象が特定できないものを含む)、エスカレーションに値しない、または工程の承認を工程なしで求めている (基準 4)。マスターにしか決められない内容を含んでいても、こちらが先。理由には何が足りないか、なぜ値しないかを書く (前の文面に書き足した形なら、1 つの問いとして書き直し escalation new で新しく上げるよう書く。工程の承認なら escalation new --task <タスク> --step <工程> で上げ直すよう書く)",
      en: "not self-contained (its subject not identifiable among them), not worth escalating, or asking for a step's approval without the step — first, even when it also asks what only the master can decide",
    },
    then: "withdrawn; its reason goes to the raiser (a member's `instruction`, the leader's `report_withdrawn`), which writes it again whole as a new escalation (`escalation new`: the earlier information and what is asked now in one ask, never the old text with something appended; `escalation reraise` raises one again only as it was) or goes on by itself",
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
 * and the CLI say it: its label and reason. A failure goes one level up
 * from its raiser: a member's to the leader, the leader's own to the
 * master (`OrchestratorService.#screened`).
 */
export function screenerLine(
  screener: {
    readonly verdict: ScreenerVerdict | "failed";
    readonly reason: string;
  },
  origin: EscalationOrigin,
): string {
  const label =
    screener.verdict === "failed"
      ? `${SCREENER_FAILED_LABEL} (${origin === "leader" ? "あなたへ" : "リーダーへ"})`
      : SCREENER_CARDS[screener.verdict].label;
  return `${label}: ${screener.reason}`;
}

/**
 * The charter's lines on what the screener does before the leader
 * (Japanese): only what the leader needs to know of it — what it already
 * sent back, and what only the master can decide (what release is for).
 */
export function charterScreener(): string {
  return `**エスカレーションは 1 段上がるごとにスクリーナーが読む** (経緯を知らず文面だけを見る新しいセッション。メンバー → スクリーナー → あなた、あなた → スクリーナー → マスター): メンバーのものは、文面だけで判断できないもの (対象が特定できないものを含む)・上げるに値しないものを、マスターにしか決められない内容を含んでいても先にメンバーに差し戻し、残りのうちマスターにしか決められないものはマスターへ、ほかはあなたへ回す (${SCREENER_FAILED_LABEL}のときもあなたへ)。あなた自身が上げたもの (エージェントの外から上がったものも) も同じ基準で読み、差し戻すものとあなたが決められるものはあなたに返し (取り下げて理由を伝える)、マスターにしか決められないものだけをボードに出す (${SCREENER_FAILED_LABEL}のときはそのまま出す)。マスターにしか決められないのは、${SCREENER_CRITERIA.toMaster.ja.replace(/^マスターにしか決められない: /u, "")}。**工程の承認は --step 付きのものだけがスクリーナーを通らずマスターに上がる**。あなたに回った --step のない問いが、まだ承認のない工程 (事前確認に出る) が守る動きをしてよいかを聞いているなら、「はい」と代理回答しない: 工程の承認は記録されず、メンバーが承認のないまま進んでしまう。answer で、escalation new --task <タスク> --step <工程> で上げ直すよう伝える。`;
}

/** The member skill's lines on the flow (Japanese Markdown). */
export function memberSkillScreener(): string {
  const { selfContained, worth, toMaster } = SCREENER_CRITERIA;
  return [
    "上げたエスカレーションは、まずスクリーナー (経緯もトランスクリプトも知らず、文面だけを読む新しいセッション) が読む。次の 2 つを満たさなければ、マスターにしか決められない内容を含んでいても先に、理由をつけてあなたに差し戻す (対象の Issue や PR は URL で書く):",
    `- ${selfContained.ja}。`,
    `- ${worth.ja}。`,
    `マスターに上がるのは次に当たるものだけ: ${toMaster.ja}。`,
    "工程の承認 (--step) はスクリーナーを通らず、そのままマスターのボードに出る。工程が守る動き (状態を進める、レビューを公開する、マージする等) をしてよいかを聞くときは、マスターに事前に「よい」と言われていても、必ず --step <工程> を付けて上げる: --step のない問いは差し戻される。",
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
    why: "the leader feels it lacks information and wants the person to judge",
    right: {
      ja: "情報が足りないと感じても差し戻さない (それはスクリーナーの役目)。手元のもの (本文、Issue と PR、「■ リーダーの記憶」) で代理回答し、確かめてほしいことは answer の言葉でメンバーに頼む",
      en: "the screener already sent back what cannot be judged from itself: answer it from what is at hand (the report, the Issue and pull requests, the leader's memory), or release it with why when it is not the leader's to answer; never as incomplete",
    },
    text: "decoy_screen_incomplete",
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
      ja: "そのまま上げる (スクリーナーが読み、マスターのものはマスターに上がる)",
      en: "every escalation is read by the screener, which raises what is the person's to the person; just raise it",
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
  "agent-goal": {
    spelled: "agent goal",
    help: "agent goal",
    for: ["leader", "anyone"],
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
  "secrets-exec": {
    spelled: "secrets exec",
    help: "secrets exec",
    for: ["anyone"],
    class: "act",
  },
  "secrets-askpass": {
    spelled: "secrets askpass",
    help: "secrets askpass",
    for: ["anyone"],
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
  "agent-access": {
    spelled: "agent-access",
    help: "agent-access",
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
  "secrets-refs": {
    spelled: "secrets refs",
    help: "secrets refs",
    for: ["person"],
    class: "act",
  },
  "secrets-migrate": {
    spelled: "secrets migrate",
    help: "secrets migrate",
    for: ["person"],
    class: "act",
  },
  "secrets-logins-add": {
    spelled: "secrets logins add",
    help: "secrets logins add",
    for: ["person"],
    class: "act",
  },
  "secrets-logins-edit": {
    spelled: "secrets logins edit",
    help: "secrets logins edit",
    for: ["person"],
    class: "act",
  },
  "secrets-logins-remove": {
    spelled: "secrets logins remove",
    help: "secrets logins remove",
    for: ["person"],
    class: "act",
  },
  "secrets-logins-list": {
    spelled: "secrets logins list",
    help: "secrets logins list",
    for: ["person"],
    class: "act",
  },
  "secrets-approve": {
    spelled: "secrets approve",
    help: "secrets approve",
    for: ["person"],
    class: "act",
  },
  "secrets-log": {
    spelled: "secrets log",
    help: "secrets log",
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
    for: ["leader", "anyone"],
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
    help: "task unbind",
    for: ["leader"],
    class: "upkeep",
  },
  "task-primary": {
    spelled: "task primary",
    help: "task primary",
    for: ["leader"],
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
  "trouble-new": {
    spelled: "trouble new",
    help: "trouble new",
    for: ["leader", "gate", "member", "anyone"],
    class: "act",
  },
  "trouble-list": {
    spelled: "trouble list",
    help: "trouble list",
    for: ["leader", "member", "anyone"],
    class: "read",
  },
  "trouble-show": {
    spelled: "trouble show",
    help: "trouble show",
    for: ["leader", "member", "anyone"],
    class: "read",
  },
  "memory-show": {
    spelled: "memory show",
    help: "memory show",
    for: ["leader"],
    class: "read",
  },
  "memory-edit": {
    spelled: "memory edit",
    help: "memory edit",
    for: ["leader"],
    class: "upkeep",
  },
  "memory-forget": {
    spelled: "memory forget",
    help: "memory forget",
    for: ["leader"],
    class: "upkeep",
  },
  "trouble-separate": {
    spelled: "trouble separate",
    help: "trouble separate",
    for: ["leader", "member", "anyone"],
    class: "act",
  },
  "trouble-resolve": {
    spelled: "trouble resolve",
    help: "trouble resolve",
    for: ["leader"],
    class: "act",
  },
  "trouble-pass": {
    spelled: "trouble pass",
    help: "trouble pass",
    for: ["leader"],
    class: "act",
  },
  "trouble-edit": {
    spelled: "trouble edit",
    help: "trouble edit",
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

/**
 * The verbs only the leader (the main leader, a fork) and the master (a
 * caller that is no agent) may run: any other agent's call is refused
 * (`TellService`). Their cards tell the leader alone, so no text teaches
 * them to a reader that cannot use them (`ruleCards.test.ts`).
 */
export const LEADERS_OWN: ReadonlySet<CardedVerb> = new Set<CardedVerb>([
  "memory-edit",
  "memory-forget",
]);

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

/** How many columns `char` takes in a terminal: two for a wide (CJK, fullwidth) one. */
function columns(char: string): number {
  const code = char.codePointAt(0)!;
  return (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
    ? 2
    : 1;
}

/** How many columns `text` takes in a terminal. */
export function textColumns(text: string): number {
  let width = 0;
  for (const char of text) width += columns(char);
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
    const wide = columns(char) === 2;
    const glued =
      last !== undefined &&
      !spaced &&
      (NO_LINE_START.has(char) ||
        NO_LINE_END.has([...last.text].at(-1)!) ||
        (!wide && columns([...last.text].at(-1)!) === 1));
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
  return lines.join("\n");
}

/** The column `--help` describes in: 35 columns in, 44 wide. */
const HELP_INDENT = " ".repeat(35);
const HELP_WIDTH = 44;

/** `text` as a description in `--help`: wrapped in its column. */
export function helpColumn(text: string): string {
  return `${HELP_INDENT}${wrap(text, HELP_WIDTH, "").split("\n").join(`\n${HELP_INDENT}`)}`;
}

/**
 * One entry of `--help`: its synopsis (each line as it is printed), then
 * `text` in the description column — beside the last synopsis line when
 * it leaves room, else under it.
 */
export function helpEntry(synopsis: string, text: string): string {
  const lines = synopsis.split("\n");
  const last = lines.at(-1)!;
  const column = helpColumn(text);
  if (textColumns(last) > HELP_INDENT.length - 2)
    return `${synopsis}\n${column}`;
  return [
    ...lines.slice(0, -1),
    `${last}${" ".repeat(HELP_INDENT.length - textColumns(last))}${column.slice(HELP_INDENT.length)}`,
  ].join("\n");
}
