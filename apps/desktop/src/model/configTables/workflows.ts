/**
 * `[[orchestrator.github.workflows."OWNER/NUMBER"]]`: the states of a
 * Project's tasks (docs/orchestrator.md, "Workflows"). What a state says,
 * each key once: its type, its reading, its check and its writing derive from
 * here, as every setting's do. What a state comes to for a task is
 * `projectWorkflow.ts`.
 */

import { APPROVE_YES, DONE_YES } from "../escalationKinds.js";
import { joined } from "../japaneseSpacing.js";
import { retiredWord } from "../retiredWords.js";
import { OBSERVED_KINDS } from "../row.js";
import { describeSchema } from "../schema.js";
import {
  setting,
  type NamedKeys,
  type OwnValue,
  type TableKeys,
  ruled,
  type TableValues,
  type ValueRefusal,
  type ValuesOf,
} from "./declare.js";
import { documentOf, readValue, requireTable, wrongIn } from "./fileValues.js";

const TEXT = { type: "string" } as const;
const ONLY_TRUE = { type: "enum", values: [true] } as const;

const refusal = (hint?: string, at?: ValueRefusal["at"]): ValueRefusal => ({
  code: "invalid_type",
  ...(at === undefined ? {} : { at }),
  ...(hint === undefined ? {} : { hint }),
});

const isBlank = (text: string): boolean => text.trim() === "";

/** A text with something in it; `hint`: what is said of one that is not. */
const filled = (hint: string) => ({
  refused: () => refusal(hint),
  rule: (text: string) => (isBlank(text) ? refusal(hint) : undefined),
});

const NEEDS_A_START = "starts_with には、空でない文字列を書いてください。";

/**
 * How the value of a fact is compared, by what the fact is: true or false,
 * one word, or some of them.
 */
const COMPARED = {
  truth: {
    equals: setting(
      { type: "boolean" },
      { means: "事実がこの真偽と同じ。", example: true },
    ),
  },
  word: {
    equals: setting(TEXT, {
      means: "事実がこの文字列と同じ。",
      example: "open",
    }),
    starts_with: setting(TEXT, {
      refused: () => refusal(NEEDS_A_START),
      rule: (text) => (text === "" ? refusal(NEEDS_A_START) : undefined),
      means: "事実がこの文字列で始まる。",
      example: "release/",
    }),
  },
  words: {
    contains: setting(TEXT, {
      ...filled("contains には、空でない文字列を書いてください。"),
      means: "事実の並びにこの文字列がある。",
      example: "publish",
    }),
  },
} as const;
type Compared = keyof typeof COMPARED;

/**
 * The fact `approved`: the task's proceeded steps. Not read from the facts but
 * from the task's approvals (`StepApproval`), so a state can say that a step
 * is not proceeded yet (`contains` with `not = true`).
 */
export const APPROVED = "approved";

/** The facts a condition may ask of, each with what its value is. */
const FACTS = {
  "issue.state": "word",
  "issue.lane": "word",
  "issue.assigned": "truth",
  "issue.assigned_to_me": "truth",
  "issue.assignees": "words",
  "pull.exists": "truth",
  "pull.state": "word",
  "pull.base": "word",
  "pull.head_branch": "word",
  "pull.authored_by_me": "truth",
  "pull.review": "word",
  "pull.checks": "word",
  "pull.comments": "words",
  "wait.met": "words",
  "cards.all_closed": "truth",
  [APPROVED]: "words",
} as const satisfies Readonly<Record<string, Compared>>;
type Fact = keyof typeof FACTS;
/** The facts read of a task's cards: all but `approved`. */
export type WorkflowField = Exclude<Fact, typeof APPROVED>;

/** What every condition says first. */
const FACT = {
  fact: setting(
    { type: "enum", values: Object.keys(FACTS) as Fact[] },
    {
      required: true,
      refused: (value) =>
        refusal(
          retiredWord("workflow fact", String(value)) ??
            `fact に書けるのは ${Object.keys(FACTS).join("、")} のどれかです。`,
        ),
      means: "見る事実。",
      example: "issue.state",
    },
  ),
} as const;

/** What every condition may say last. */
const NOT = {
  not: setting(
    { type: "boolean" },
    { means: "true なら、当てはまらないときに当てはまる。", example: true },
  ),
} as const;

type By<C extends Compared> = TableValues<{
  readonly keys: (typeof COMPARED)[C];
}>;
export type StateCondition = TableValues<{
  readonly keys: typeof FACT & typeof NOT;
}> & {
  readonly equals?: By<"truth" | "word">["equals"];
} & Pick<By<"word">, "starts_with"> &
  By<"words">;

/** A condition of `fact`, as a table of its own keys: one comparison, of those its value has. */
function conditionTable(fact: Fact): TableKeys {
  const compared: TableKeys["keys"] = COMPARED[FACTS[fact]];
  const names = Object.keys(compared);
  const takes = `fact = "${fact}" の条件には ${names.join(" か ")} を${names.length > 1 ? "、どちらか 1 つだけ" : ""}書いてください。`;
  return {
    keys: { ...FACT, ...compared, ...NOT },
    stray: (key) =>
      Object.values(COMPARED).some((keys) => Object.hasOwn(keys, key))
        ? refusal(takes)
        : undefined,
    rule: (condition: Readonly<Record<string, unknown>>) =>
      names.filter((name) => condition[name] !== undefined).length === 1
        ? undefined
        : refusal(takes),
  };
}

/** A condition of a state: its `fact` says how it is compared. */
const CONDITION: OwnValue<StateCondition> = {
  keysSaid: {
    keys: { ...FACT, ...COMPARED.word, ...COMPARED.words, ...NOT },
  },
  read: (written, path) => {
    const table = requireTable(written, path);
    const fact = readValue(
      FACT.fact,
      table["fact"],
      [...path, "fact"],
      table,
    ) as Fact;
    return readValue(conditionTable(fact), table, path) as StateCondition;
  },
  wrong: (condition, path) =>
    wrongIn(conditionTable(condition.fact), condition, path),
  document: (condition) =>
    documentOf(conditionTable(condition.fact), condition),
};

/** Where DevHub puts a task's Issue to have it in the state. */
const ENTRY = ruled(
  {
    optional: true,
    keys: {
      lane: setting(TEXT, {
        ...filled("lane には、レーンの名前を書いてください。"),
        means: "Issue を置くレーン。",
        example: "In Progress",
      }),
      assign_to_me: setting(ONLY_TRUE, {
        refused: () =>
          refusal(
            "assign_to_me に書けるのは true だけです。割り当てないなら、キーを消してください。",
          ),
        means: "Issue をマスターに割り当てる。",
        example: true,
      }),
    },
  },
  (entry) =>
    entry.lane === undefined && entry.assign_to_me === undefined
      ? refusal(
          "entry には lane か assign_to_me の少なくとも 1 つを書いてください。",
        )
      : undefined,
);
export type WorkflowEntry = ValuesOf<typeof ENTRY>;

/** What `primary_entry_point` must be, said when it is not. */
const PRIMARY_ENTRY_POINT_RULE =
  "Project のワークフローごとに、ちょうど 1 つの状態に primary_entry_point = true を付け、その状態に entry の表を置いてください（DevHub は起動時に、どれにも当てはまらないタスクをそこへ入れます: docs/orchestrator.md「Reading and entering」）。";

/** What `drop` must be, said when it is not. */
const DROP_RULE =
  "drop = true は、DevHub が規則でタスクを外す状態の印です（docs/orchestrator.md「Workflows」）。値は true だけで、entry のある状態や primary_entry_point の状態には付けられません。";

const APPROVAL_RULE =
  'approval = "<step>" は、タスクがこの状態に入る前にマスターが許す工程（それを名指すエスカレーション: --step）の名前です。空でない文字列で、primary_entry_point の状態や drop の状態には付けられません。';

const EXIT_APPROVAL_RULE =
  'exit_approval = "<step>" は、タスクがこの状態を出る前にマスターが許す工程（それを名指すエスカレーション: --step）の名前です。許しなく出たことはメンバーとリーダーに伝え、書き戻しません。空でない文字列で、done = "auto" の状態や drop の状態には付けられません。';

/** What the master's 進める on a step is good for. */
export const STEP_IS_USED = "留まるのは止めず、出ると使い切る";

/** What `mute` takes, said when it is refused. */
const MUTE_RULE = `mute には、タスクのカードで見るイベントを重複なく並べます: ${[...OBSERVED_KINDS].join("、")}`;

const DONE = { type: "enum", values: ["confirm", "self", "auto"] } as const;

/** What each way a task is done in a state is. */
const DONE_SAYS: Readonly<Record<(typeof DONE.values)[number], string>> = {
  confirm: `task done が done を上げ、マスターの ${DONE_YES} で閉じる`,
  self: `task done で確かめずにすぐ閉じる。${DONE_YES} と同じ`,
  auto: "タスクがその状態に入るとすぐ DevHub が規則で閉じる",
};

/** The ways a task is done in a state: what `done` takes. */
const DONE_WAYS = DONE.values
  .map((way) => `"${way}"（${DONE_SAYS[way]}）`)
  .join("、");

/** What `done` takes, said when it is refused. */
const DONE_RULE = `done には ${DONE_WAYS} のどれかを書きます`;

/** `rule`, and what the state called `name` has instead. */
const notBy = (rule: string, name: unknown, value: unknown): string =>
  `${rule}。状態「${String(name)}」には ${JSON.stringify(value)} と書かれています`;

const WORK = {
  type: "enum",
  values: ["active", "waiting", "deferred", "paused"],
} as const;

/** The keys of a state, in the order they are written. */
const STATE_KEYS = {
  name: setting(TEXT, {
    required: true,
    ...filled("状態の name には、空でない名前を書いてください。"),
    means: "状態の名前。ワークフローの中で 1 つだけ。",
    example: "review",
  }),
  /** Absent exactly on a `done = "auto"` state: nobody works there, DevHub closes the task. */
  work: setting(WORK, {
    refused: (value) =>
      refusal(
        retiredWord("workflow work", String(value)) ??
          joined("work に書けるのは", describeSchema(WORK), "です。"),
      ),
    means: `作業のモード（${WORK.values.join("、")}）。done = "auto" の状態だけが持たない。`,
    example: "active",
  }),
  when: { required: true, entry: CONDITION },
  instruction: setting(TEXT, {
    means: "その状態にいるタスクのメンバーへの指示。",
    example: "レビューの指摘に答える。",
  }),
  /**
   * Where work outside the workflow is put back in: exactly one state per
   * workflow, with an `entry` (docs/orchestrator.md, "Reading and
   * entering"). At DevHub's start every unmatched task is entered here.
   */
  primary_entry_point: setting(ONLY_TRUE, {
    refused: () => refusal(PRIMARY_ENTRY_POINT_RULE),
    means:
      "Project ごとにちょうど 1 つの状態が true で、entry を持つ: DevHub の起動時、Issue がどの状態にも当てはまらないタスクはすべてそこへ入れる（ログに残し、リーダーに伝える）。",
    example: true,
  }),
  /**
   * A task whose Issue matches this state is dropped by rule: DevHub stops
   * tracking it (`task drop`: its agents stopped, its worktrees cleaned),
   * logged and told to the main leader; GitHub is not touched. Never with
   * `entry` or `primary_entry_point`: a state DevHub enters a task into is
   * not one it drops it from.
   */
  drop: setting(ONLY_TRUE, {
    refused: () => refusal(DROP_RULE),
    means:
      "true の状態（entry や primary_entry_point とは使えない）のタスクは規則で外す: DevHub は追跡をやめてリーダーに伝える。GitHub には触れない。",
    example: true,
  }),
  /**
   * The step the person must let the task proceed to before it enters this
   * state: the state matches only while the step is proceeded
   * (`StepApproval`) — recorded by 「すすめてよい」 on the member's escalation
   * for it (`--step`, an `approval`), kept while the task stays in a state of
   * the step, consumed when it leaves. The gate is on entering, never on
   * staying.
   */
  approval: setting(TEXT, {
    ...filled(APPROVAL_RULE),
    means: `"<step>" の状態には、その工程についてのメンバーのエスカレーション（--step）にマスターの答えが「${APPROVE_YES}」のときだけ入る（${STEP_IS_USED}）。`,
    example: "publish",
  }),
  /**
   * The step the person must let the task proceed to before it leaves this
   * state: read in the state, the task may be read in another only while the
   * step is proceeded; a move out without it is said, never written back
   * (`workflowBreach`). The proceed is in use while the task is in the state,
   * and consumed when it leaves.
   */
  exit_approval: setting(TEXT, {
    ...filled(EXIT_APPROVAL_RULE),
    means: `"<step>" の状態は、その工程の「${APPROVE_YES}」があるときだけ出られる。approval と exit_approval のどちらかを工程なしで越える GitHub での移動は、移動ごとに 1 度メンバー、リーダー、マスターに伝え、書き戻さない。`,
    example: "publish",
  }),
  /**
   * How a task is done in the state (docs/orchestrator.md, "Completion"):
   * `confirm` — `task done` raises the `done` escalation, the master's
   * 「完了」 closes the task; `self` — `task done` closes it at once, as
   * 「完了」 would; `auto` — DevHub closes it by rule as soon as it is read
   * in the state (the completion evaluator), `task done` there closing it
   * at once too. Absent: `task done` there raises the escalation with the
   * state said at its head, for the master to judge.
   */
  done: setting(DONE, {
    refused: (value, state) =>
      refusal(notBy(DONE_RULE, state?.["name"], value)),
    means: `その状態でのタスクの完了の仕方: ${DONE_WAYS}。"auto" の状態に入るのがいつかは自分の when が言う（例: { fact = "cards.all_closed", equals = true }）。エージェントの番はなく、エージェントを止めてワークツリーを消す。そこで作業する者はいないので work も entry も drop も持たず、そこでの task done もすぐ閉じる。done がなければ、task done はいまの状態を先頭に書いて done を上げ、マスターが決める。`,
    example: "confirm",
  }),
  /**
   * The task's events DevHub observes on its cards (`OBSERVED_KINDS`) that are
   * not said while the task is in this state: read by the one reading of a
   * task's observations (`readInvariant`), so a muted event is told to
   * nobody, and is said again once the task is read in a state that does not
   * mute it, if it still holds.
   */
  mute: setting(
    { type: "list", of: { type: "enum", values: [...OBSERVED_KINDS] } },
    {
      refused: (value, state) =>
        refusal(notBy(MUTE_RULE, state?.["name"], value)),
      means: `タスクがその状態にある間は知らせない、タスクのカードで見るイベント（${[...OBSERVED_KINDS].join("、")}）の並び。`,
      example: ["ci_failing", "review_comments"],
    },
  ),
  entry: ENTRY,
} as const satisfies TableKeys["keys"];

export type WorkflowState = TableValues<{ readonly keys: typeof STATE_KEYS }>;
export type DoneMode = NonNullable<WorkflowState["done"]>;

/** Why the values each key of a state takes are refused together. */
function stateRefusal(state: WorkflowState): ValueRefusal | undefined {
  const { name, work, when, entry, drop, approval, exit_approval, mute } =
    state;
  const primary = state.primary_entry_point;
  const auto = state.done === "auto";
  const at = (key: keyof WorkflowState, hint: string) => refusal(hint, [key]);
  // A done = "auto" state is not worked in: the task closes there.
  if (auto && work !== undefined)
    return at(
      "work",
      `状態「${name}」は done = "auto" です: タスクが入るとすぐ DevHub が閉じるので、そこで作業する者はいません。work を消してください`,
    );
  if (!auto && work === undefined)
    return at(
      "work",
      joined(
        `状態「${name}」に work がありません。`,
        describeSchema(WORK),
        "を書いてください。",
      ),
    );
  // Closing by rule is said by the state's own conditions, never by "whatever
  // else matches": a catch-all would close every task the other states miss.
  if (auto && when.length === 0)
    return at(
      "done",
      `状態「${name}」は done = "auto" で条件がありません: ほかのどの状態にも当てはまらないタスクをすべて閉じてしまいます。作業が終わる条件を when に書いてください（例: { fact = "cards.all_closed", equals = true }）`,
    );
  // DevHub enters a task into a state to put work back in; entering one that
  // closes it would close the work instead.
  if (entry !== undefined && auto)
    return at(
      "entry",
      `状態「${name}」は done = "auto" です: タスクを入れると閉じてしまいます。DevHub が入れるのは作業が続く状態だけです`,
    );
  if (entry !== undefined && when.length === 0)
    return at(
      "entry",
      `状態「${name}」には条件（when）がありません: 入れたタスクがこの状態にあると読めません。when を書くか、entry を消してください`,
    );
  // The primary entry point is entered by DevHub: it needs an entry.
  if (primary !== undefined && entry === undefined)
    return at("primary_entry_point", PRIMARY_ENTRY_POINT_RULE);
  if (drop !== undefined && (entry !== undefined || primary !== undefined))
    return at("drop", DROP_RULE);
  // Dropped or closed by rule: one state does one.
  if (drop !== undefined && auto)
    return at(
      "done",
      `状態「${name}」は drop = true で done = "auto" です: DevHub がそこでタスクを外しつつ完了として閉じることになります。どちらか一方にしてください`,
    );
  // Never on the primary entry point: work outside the workflow is put back
  // there unconditionally. Nor on a state DevHub drops by.
  if (approval !== undefined && (primary !== undefined || drop !== undefined))
    return at("approval", APPROVAL_RULE);
  // Never on a state the task does not stay in.
  if (exit_approval !== undefined && (auto || drop !== undefined))
    return at("exit_approval", EXIT_APPROVAL_RULE);
  if (
    mute !== undefined &&
    (mute.length === 0 || new Set(mute).size !== mute.length)
  )
    return at("mute", notBy(MUTE_RULE, name, mute));
  return undefined;
}

/** The steps a state names: its `approval` and its `exit_approval`. */
export function stateSteps(state: WorkflowState): readonly string[] {
  return [state.approval, state.exit_approval].filter(
    (one): one is string => one !== undefined,
  );
}

/** Every step a workflow names (`stateSteps` of each state), once each. */
export function workflowSteps(
  states: readonly WorkflowState[],
): readonly string[] {
  return [...new Set(states.flatMap(stateSteps))];
}

/** Why the states of one workflow are refused together. */
function workflowRefusal(
  states: readonly WorkflowState[],
): ValueRefusal | undefined {
  if (states.length === 0)
    return refusal("ワークフローには、少なくとも 1 つの状態を書いてください。");
  const steps = workflowSteps(states);
  for (const [index, { name, when }] of states.entries()) {
    if (states.findIndex((one) => one.name === name) < index)
      return refusal(
        `状態「${name}」が 2 つあります。どちらかの name を変えてください。`,
        [index, "name"],
      );
    if (when.length === 0 && index < states.length - 1)
      return refusal(
        `状態「${name}」には条件がありません。when = [] は「ほかのどの状態にも当てはまらない」で、最後の状態にだけ書けます。`,
        [index, "when"],
      );
    // `approved` names a step of this workflow: some state's approval or
    // exit_approval.
    for (const [ordinal, { fact, contains = "" }] of when.entries())
      if (fact === APPROVED && !steps.includes(contains))
        return refusal(
          `"${contains}" はこのワークフローの工程ではありません: approved には、どれかの状態の approval = "<step>" か exit_approval = "<step>" を書きます`,
          [index, "when", ordinal, "contains"],
        );
  }
  return states.filter((one) => one.primary_entry_point === true).length === 1
    ? undefined
    : refusal(PRIMARY_ENTRY_POINT_RULE, ["primary_entry_point"]);
}

/** The facts compared as `one`, in words. */
const factsOf = (one: Compared): string =>
  Object.entries(FACTS)
    .filter(([, compared]) => compared === one)
    .map(([fact]) => fact)
    .join("、");

/** Each of `keys` that says what it does, and that, for the reference. */
const said = (keys: TableKeys["keys"]): string =>
  Object.entries(keys)
    .flatMap(([key, one]) =>
      "means" in one && one.means !== undefined ? [`${key}: ${one.means}`] : [],
    )
    .join("");

export const WORKFLOWS = {
  each: {
    entry: {
      keys: STATE_KEYS,
      // By name, saying what to write, and never as a retired key of the
      // settings is: that one alone would be left out, and a state read
      // without the guard its author wrote lets tasks through.
      stray: (key) => {
        const hint = retiredWord("workflow state", key);
        return hint === undefined ? undefined : refusal(hint);
      },
      rule: stateRefusal,
    },
    rule: workflowRefusal,
  },
  unsaid: {},
  type: "table of Project references to arrays of workflow states",
  means: `結びつけた Issue と、登録した Project で見た事実からタスクを分類する。各状態は条件、作業のモード、任意の entry の置き場所を宣言する。状態のキー: ${said(STATE_KEYS)}when: 条件の並びで、すべてが成り立つときに当てはまる。[] は最後の状態だけで、ほかのどの状態にも当てはまらないとき。1 つの条件は事実 fact と比べ方で、not = true は逆にする。equals は ${factsOf("truth")}（true か false）と ${factsOf("word")}（文字列。starts_with も使える）、contains は ${factsOf("words")}。事実 approved（contains = "<step>"、not = true）は、その工程がまだ進んでいない間だけ状態に当てはまる（1 つのレーンの 2 つの状態のため）。entry: タスクをその状態に入れるときに DevHub が書く置き場所（${Object.keys(ENTRY.keys).join("、")}）。docs/orchestrator.md の Project workflows を参照。`,
  example: {
    "my-org/7": [
      {
        name: "open",
        work: "active",
        primary_entry_point: true,
        entry: { assign_to_me: true },
        when: [
          { fact: "issue.state", equals: "open" },
          { fact: "issue.assigned_to_me", equals: true },
        ],
      },
      {
        name: "担当が他の人",
        work: "paused",
        when: [
          { fact: "issue.state", equals: "open" },
          { fact: "issue.assigned_to_me", equals: false },
        ],
      },
      {
        name: "closed",
        done: "auto",
        when: [
          { fact: "issue.state", equals: "closed" },
          { fact: "cards.all_closed", equals: true },
        ],
      },
    ],
  },
} as const satisfies NamedKeys;
export type ProjectWorkflows = ValuesOf<typeof WORKFLOWS>;
