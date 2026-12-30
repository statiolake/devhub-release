import { isOneOf } from "../oneOf.js";
import { firstTwice } from "../twice.js";
import {
  DEFAULT_ACTION_NAME,
  ACTION_TRIGGERS,
  BUILT_IN_ACTIONS,
  isSmartButtonTrigger,
  type AgentActionTrigger,
  ACTION_SENT,
} from "../agentActions.js";
import {
  setting,
  type ConfigPart,
  type ValueRefusal,
  type ValuesOf,
} from "./declare.js";
import { idRefusal, profileNameRefusal } from "./names.js";
import type { TomlPath } from "../tomlPath.js";

export const noIssueAction = (id: string): string =>
  `'${id}' という Issue のアクションはありません。`;

const isTrigger = (name: string): name is AgentActionTrigger =>
  isOneOf(ACTION_TRIGGERS, name);

export const shippedAs = (id: string) =>
  BUILT_IN_ACTIONS.find((one) => one.id === id);

/** What a key left out is, of an action DevHub does not ship: nobody has seen that wording go out yet. */
const UNSHIPPED = { confirm_before_send: true, button: true } as const;

/**
 * `[agent_actions.<trigger>.<id>]`: what DevHub says to an Agent when it takes
 * an action on the person's behalf, over the actions DevHub ships.
 *
 * Tables, and not an array of tables: an array is a list a file states in
 * full, so a file that had ever saved one action would have deleted every
 * other, those DevHub adds afterwards too. A key somebody writes is a key
 * somebody wrote, and everything else is still there: a file that mentions
 * one action changes that one, and `enabled = false` is how one is taken away.
 *
 * What an action DevHub ships leaves out is as it ships it; of any other, as
 * `UNSHIPPED`.
 *
 * See `model/agentActions.ts` for the triggers, the variables each one offers
 * and the skill notation.
 */
export const AGENT_ACTIONS = {
  kind: "named",
  name: "agent_actions",
  header: "[agent_actions.<trigger>.<id>]",
  docs: "docs/agent-gui.md#agent-actions-and-smart-buttons",
  named: (trigger: string) =>
    isTrigger(trigger) ? undefined : { code: "unknown_key" },
  each: {
    kind: "named",
    named: idRefusal,
    each: {
      kind: "table",
      rule: (
        action: Partial<Pick<ConfiguredAgentAction, "display_name" | "button">>,
        path: TomlPath,
      ): ValueRefusal | undefined => {
        const [, trigger, id] = path as [string, AgentActionTrigger, string];
        if (action.button !== undefined && !isSmartButtonTrigger(trigger))
          return { code: "unknown_key", at: ["button"] };
        return action.display_name === undefined && shippedAs(id) === undefined
          ? { ...profileNameRefusal("")!, at: ["display_name"] }
          : undefined;
      },
      keys: {
        display_name: setting(
          { type: "string" },
          {
            rule: profileNameRefusal,
            means: `アクションのラベル。トリガー: ${ACTION_TRIGGERS.join("、")}。組み込みの id なら変更し、新しい id なら足す。`,
            example: "Answer the reviewers",
            row: {
              label: "名前",
              name: "Agent Action の名前",
              placeholder: DEFAULT_ACTION_NAME,
            },
          },
        ),
        template: setting(
          { type: "string" },
          {
            typeNote: "（{{VARS}} 入り）",
            means: "エージェントに送る文言。",
            example: "{{PR_URL}} のレビューに対応して",
            row: { label: "メッセージ", name: "Agent Action のメッセージ" },
          },
        ),
        confirm_before_send: setting(
          { type: "boolean" },
          {
            means: `先に文言を見せて確かめる（既定: DevHub のアクションでは ${BUILT_IN_ACTIONS.filter(
              (one) => one.confirm_before_send,
            )
              .map((one) => one.id)
              .join(
                "、",
              )} だけ true、自分のものは ${String(UNSHIPPED.confirm_before_send)}）。`,
            example: true,
            row: { label: "送信前に確認" },
          },
        ),
        button: setting(
          { type: "boolean" },
          {
            typeNote: "（issue には使えない）",
            means: `Smart Button として描く（既定 ${String(UNSHIPPED.button)}）。`,
            example: false,
            row: {
              label: "Smart Buttons として表示",
              help: "条件を満たす間、待機中のエージェントのペーンに出す。",
            },
          },
        ),
        enabled: setting(
          { type: "boolean" },
          {
            default: true,
            example: false,
            row: {
              label: "このアクションを提供",
              help: "オフにすると、消さずに隠す。文面は残る。",
            },
          },
        ),
        /**
         * A number rather than the file's key order: a table's keys are a set,
         * and the order of four buttons in a row is something a person
         * arranges.
         */
        order: setting(
          { type: "number" },
          { means: "トリガーのアクションの中での位置。", example: 1 },
        ),
      },
    },
  },
} as const satisfies ConfigPart;

export const RETIRED_ACTION_KEYS = {
  "agent_actions.issue.*.start": {
    kind: "removed",
    removed: `Issue アクションは、いつも${ACTION_SENT}。送る前にウインドウで確認するかどうかは \`confirm_before_send\` で決めます。`,
  },
} as const;

export interface ConfiguredAgentAction {
  readonly trigger: AgentActionTrigger;
  readonly id: string;
  readonly display_name: string;
  readonly template: string;
  /**
   * Whether the wording is put in front of the person before it is sent.
   *
   * Per action rather than per place it is fired from: a template is a sentence
   * somebody wrote once and may be right every time ("commit what is here") or
   * worth a look every time ("implement this Issue"), and that is a property of
   * the wording, not of the button.
   */
  readonly confirm_before_send: boolean;
  /**
   * Whether a Smart Button is drawn for it while its trigger's condition holds.
   * Off, the action is still in the Agent actions sheet (`send_agent_action`):
   * it is about the pane offering it unasked, not about whether it exists. An
   * Issue action's is always `false` and never written or read.
   */
  readonly button: boolean;
  /**
   * Whether this action exists at all: the way a person removes one DevHub
   * ships, since "not mentioned" is not "gone".
   */
  readonly enabled: boolean;
}

type ActionTables = ValuesOf<typeof AGENT_ACTIONS>;

export function actionOf(
  trigger: AgentActionTrigger,
  id: string,
  said: ActionTables[string][string] | undefined,
): ConfiguredAgentAction {
  const shipped = shippedAs(id);
  return {
    trigger,
    id,
    display_name: said?.display_name ?? shipped?.display_name ?? "",
    template: said?.template ?? shipped?.template ?? "",
    confirm_before_send:
      said?.confirm_before_send ??
      shipped?.confirm_before_send ??
      UNSHIPPED.confirm_before_send,
    button: isSmartButtonTrigger(trigger) && (said?.button ?? UNSHIPPED.button),
    enabled: said?.enabled ?? AGENT_ACTIONS.each.each.keys.enabled.default,
  };
}

/**
 * The actions `tables` gives. An id DevHub ships is that action whichever
 * trigger it is written under: written under another, it is no longer under the
 * one it ships with.
 */
export function actionsOf(
  tables: ActionTables,
): readonly ConfiguredAgentAction[] {
  const named = new Set(Object.values(tables).flatMap(Object.keys));
  return ACTION_TRIGGERS.flatMap((trigger) => {
    const written = tables[trigger] ?? {};
    const ids = new Set([
      ...BUILT_IN_ACTIONS.filter(
        (one) =>
          one.trigger === trigger && (one.id in written || !named.has(one.id)),
      ).map(({ id }) => id),
      ...Object.keys(written),
    ]);
    return [...ids]
      .map((id, index) => {
        const own = shippedAs(id)?.trigger !== trigger;
        const said = written[id];
        return {
          action: actionOf(trigger, id, said),
          // The person's own go after DevHub's: a new button is at the end of
          // the row, not in the middle of it.
          order: said?.order ?? (own ? BUILT_IN_ACTIONS.length : index),
        };
      })
      .sort((left, right) => left.order - right.order)
      .map(({ action }) => action);
  });
}

/**
 * `actions` as the file has them, each with its place. Each trigger has its
 * table, with no action in it too: a table that is not said is one taken away,
 * and what DevHub leaves out of it would go with it.
 */
export function actionTables(
  actions: readonly ConfiguredAgentAction[],
): ActionTables {
  const tables: Record<
    string,
    Record<string, ActionTables[string][string]>
  > = Object.fromEntries(ACTION_TRIGGERS.map((trigger) => [trigger, {}]));
  for (const { trigger, id, button, ...action } of actions) {
    const group = (tables[trigger] ??= {});
    group[id] = {
      ...action,
      ...(isSmartButtonTrigger(trigger) ? { button } : {}),
      order: Object.keys(group).length,
    };
  }
  return tables;
}

/**
 * An action whose id another has too: the flow's answer names an action by its
 * id.
 */
export function actionTwice(
  actions: readonly ConfiguredAgentAction[],
): { readonly path: TomlPath; readonly other: TomlPath } | undefined {
  const pathOf = ({ trigger, id }: ConfiguredAgentAction): TomlPath => [
    AGENT_ACTIONS.name,
    trigger,
    id,
  ];
  const twice = firstTwice(actions, ({ id }) => id);
  return twice === undefined
    ? undefined
    : {
        path: pathOf(actions[twice.at]!),
        other: pathOf(actions[twice.before]!),
      };
}
