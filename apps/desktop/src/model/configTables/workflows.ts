/**
 * The states of a Project's tasks, as
 * `[[orchestrator.github.workflows."OWNER/NUMBER"]]` declares them
 * (`docs/orchestrator.md`, "Workflows"). What they come to for a task is
 * `projectWorkflow.ts`.
 */

import {
  APPROVE_YES,
  AUTO_CLOSES,
  CLOSES_UNASKED,
  DONE_CLOSES,
  AUTO_DONE_TOO,
} from "../escalationKinds.js";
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

const filled = (hint: string) => ({
  refused: () => refusal(hint),
  rule: (text: string) => (isBlank(text) ? refusal(hint) : undefined),
});

const NEEDS_A_START = "starts_with には、空でない文字列を書いてください。";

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

/** Not read from the facts but from the task's approvals (`StepApproval`). */
export const APPROVED = "approved";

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
export type WorkflowField = Exclude<Fact, typeof APPROVED>;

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

function conditionTable(fact: Fact): TableKeys {
  const compared: TableKeys["keys"] = COMPARED[FACTS[fact]];
  const names = Object.keys(compared);
  const takes = `fact = "${fact}" の条件には ${names.join(" か ")} を${names.length > 1 ? "、どちらか 1 つだけ" : ""}書いてください。`;
  return {
    kind: "table",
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
  kind: "own",
  keysSaid: {
    kind: "table",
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

const ENTRY = ruled(
  {
    kind: "table",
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

const PRIMARY_ENTRY_POINT_RULE =
  "Project のワークフローごとに、ちょうど 1 つの状態に primary_entry_point = true を付け、その状態に entry の表を置いてください（DevHub は起動時に、どれにも当てはまらないタスクをそこへ入れます: docs/orchestrator.md「Reading and entering」）。";

const DROP_RULE =
  "drop = true は、DevHub が規則でタスクを外す状態の印です（docs/orchestrator.md「Workflows」）。値は true だけで、entry のある状態や primary_entry_point の状態には付けられません。";

const STEP_NAMED =
  "マスターが許す工程（それを名指すエスカレーション: --step）の名前です";

const APPROVAL_RULE = `approval = "<step>" は、タスクがこの状態に入る前に${STEP_NAMED}。空でない文字列で、primary_entry_point の状態や drop の状態には付けられません。`;

const EXIT_APPROVAL_RULE = `exit_approval = "<step>" は、タスクがこの状態を出る前に${STEP_NAMED}。空でない文字列で、done = "auto" の状態や drop の状態には付けられません。`;

const STEP_IS_USED = "留まるのは止めず、出ると使い切る";
export const ENTERED_ONCE_ALLOWED = `その工程についてのメンバーのエスカレーション（工程を名指す --step）への、そのときのタスクの前提でのマスターの答えが「${APPROVE_YES}」のときだけ入る（${STEP_IS_USED}）`;
export const MOVED_PAST_A_STEP =
  "approval と exit_approval のどちらかを工程なしで越える GitHub での移動は、移動ごとにリーダーに伝え、残ればマスターに困りごととして出し、書き戻さない";
export const STEP_OF_A_STATE =
  'approved に書けるのは、どれかの状態の approval = "<step>" か exit_approval = "<step>" の工程だけ';

const MUTED_EVENTS = `タスクのカードで見るイベント（${[...OBSERVED_KINDS].join("、")}）`;
const MUTE_RULE = `mute には、${MUTED_EVENTS}を重複なく並べます`;

const DONE = { type: "enum", values: ["confirm", "self", "auto"] } as const;

const DONE_SAYS: Readonly<Record<(typeof DONE.values)[number], string>> = {
  confirm: `task done が完了のエスカレーションを上げ、${DONE_CLOSES}`,
  self: `task done で、${CLOSES_UNASKED}`,
  auto: AUTO_CLOSES,
};

const DONE_WAYS = DONE.values
  .map((way) => `"${way}"（${DONE_SAYS[way]}）`)
  .join("、");

const DONE_RULE = `done には ${DONE_WAYS} のどれかを書きます`;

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
  work: setting(WORK, {
    refused: (value) =>
      refusal(
        retiredWord("workflow work", String(value)) ??
          joined("work に書けるのは", describeSchema(WORK), "です。"),
      ),
    means: `作業のモード（${WORK.values.join("、")}）。done = "auto" の状態だけが持たない。`,
    example: "active",
  }),
  when: { kind: "list", required: true, entry: CONDITION },
  instruction: setting(TEXT, {
    means: "その状態にいるタスクのメンバーへの指示。",
    example: "レビューの指摘に答える。",
  }),
  primary_entry_point: setting(ONLY_TRUE, {
    refused: () => refusal(PRIMARY_ENTRY_POINT_RULE),
    means:
      "Project ごとにちょうど 1 つの状態が true で、entry を持つ: DevHub の起動時、Issue がどの状態にも当てはまらないタスクはすべてそこへ入れる（ログに残し、リーダーに伝える）。",
    example: true,
  }),
  drop: setting(ONLY_TRUE, {
    refused: () => refusal(DROP_RULE),
    means:
      "true の状態（entry や primary_entry_point とは使えない）のタスクは規則で外す: DevHub は追跡をやめてリーダーに伝える。GitHub には触れない。",
    example: true,
  }),
  approval: setting(TEXT, {
    ...filled(APPROVAL_RULE),
    means: `"<step>" の状態には、${ENTERED_ONCE_ALLOWED}。`,
    example: "publish",
  }),
  exit_approval: setting(TEXT, {
    ...filled(EXIT_APPROVAL_RULE),
    means: `"<step>" の状態は、その工程の「${APPROVE_YES}」があるときだけ出られる。${MOVED_PAST_A_STEP}。`,
    example: "publish",
  }),
  done: setting(DONE, {
    refused: (value, state) =>
      refusal(notBy(DONE_RULE, state?.["name"], value)),
    means: `その状態でのタスクの完了の仕方: ${DONE_WAYS}。"auto" の状態に入るのがいつかは自分の when が言う（例: { fact = "cards.all_closed", equals = true }）。エージェントの番はなく、エージェントを止めてワークツリーを消す。そこで作業する者はいないので work も entry も drop も持たず、${AUTO_DONE_TOO}。done がなければ、task done はいまの状態を先頭に書いて done を上げ、マスターが決める。`,
    example: "confirm",
  }),
  mute: setting(
    { type: "list", of: { type: "enum", values: [...OBSERVED_KINDS] } },
    {
      refused: (value, state) =>
        refusal(notBy(MUTE_RULE, state?.["name"], value)),
      means: `タスクがその状態にある間は知らせない、${MUTED_EVENTS}の並び。`,
      example: ["ci_failing", "review_comments"],
    },
  ),
  entry: ENTRY,
} as const satisfies TableKeys["keys"];

export type WorkflowState = TableValues<{ readonly keys: typeof STATE_KEYS }>;
export type DoneMode = NonNullable<WorkflowState["done"]>;

function stateRefusal(state: WorkflowState): ValueRefusal | undefined {
  const { name, work, when, entry, drop, approval, exit_approval, mute } =
    state;
  const primary = state.primary_entry_point;
  const auto = state.done === "auto";
  const at = (key: keyof WorkflowState, hint: string) => refusal(hint, [key]);
  if (auto && work !== undefined)
    return at(
      "work",
      `状態「${name}」は done = "auto" です（${AUTO_CLOSES}）。そこで作業する者はいないので、work を消してください`,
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
  if (entry !== undefined && auto)
    return at(
      "entry",
      `状態「${name}」は done = "auto" です（${AUTO_CLOSES}）。DevHub が入れるのは作業が続く状態だけです。entry を消してください`,
    );
  if (entry !== undefined && when.length === 0)
    return at(
      "entry",
      `状態「${name}」には条件（when）がありません: 入れたタスクがこの状態にあると読めません。when を書くか、entry を消してください`,
    );
  if (primary !== undefined && entry === undefined)
    return at("primary_entry_point", PRIMARY_ENTRY_POINT_RULE);
  if (drop !== undefined && (entry !== undefined || primary !== undefined))
    return at("drop", DROP_RULE);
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

export function stateSteps(state: WorkflowState): readonly string[] {
  return [state.approval, state.exit_approval].filter(
    (one): one is string => one !== undefined,
  );
}

export function workflowSteps(
  states: readonly WorkflowState[],
): readonly string[] {
  return [...new Set(states.flatMap(stateSteps))];
}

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
    for (const [ordinal, { fact, contains = "" }] of when.entries())
      if (fact === APPROVED && !steps.includes(contains))
        return refusal(
          `"${contains}" はこのワークフローの工程ではありません: ${STEP_OF_A_STATE}です`,
          [index, "when", ordinal, "contains"],
        );
  }
  return states.filter((one) => one.primary_entry_point === true).length === 1
    ? undefined
    : refusal(PRIMARY_ENTRY_POINT_RULE, ["primary_entry_point"]);
}

const factsOf = (one: Compared): string =>
  Object.entries(FACTS)
    .filter(([, compared]) => compared === one)
    .map(([fact]) => fact)
    .join("、");

const said = (keys: TableKeys["keys"]): string =>
  Object.entries(keys)
    .flatMap(([key, one]) =>
      "means" in one && one.means !== undefined ? [`${key}: ${one.means}`] : [],
    )
    .join("");

export const WORKFLOWS = {
  kind: "named",
  each: {
    kind: "list",
    entry: {
      kind: "table",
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
