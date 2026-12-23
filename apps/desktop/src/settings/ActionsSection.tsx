/**
 * What an agent is told when work starts: a collection of actions.
 */

import {
  ACTION_TRIGGERS,
  ACTION_VARIABLES,
  type AgentActionTrigger,
  BUILT_IN_ACTIONS,
  DEFAULT_ACTION_TEMPLATE,
  isSmartButtonTrigger,
  TRIGGER_NAMES,
  unfilledIn,
  variablesSaid,
} from "../model/agentActions";
import type { Config } from "../model/config";
import { listEdits } from "../model/settingsChange";
import { actionOf, AGENT_ACTIONS } from "../model/configTables/agentActions";
import { Collection, useEntries } from "./Collection";
import { entryRows, textProblem, type ApplyEdits } from "./SettingRow";
import {
  Group,
  Popup,
  ResetLink,
  useSettingShown,
  Row,
  TextArea,
  WideRow,
} from "./controls";

/**
 * The id a new action gets, and the only place one is ever chosen.
 *
 * An id is DevHub's name for an action, not the person's: the display name is
 * the human-facing one, and this is what the file keys the table on. So it is
 * generated once and never changes: a changed key is a new table, and the old
 * one would stay in the file beside it.
 *
 * A UUID, prefixed because an identifier in this configuration starts with a
 * letter (`model/config.ts`, `validateId`) and a UUID may start with a digit.
 * The prefix carries no meaning and nothing reads it — an id somebody typed by
 * hand years ago is just as opaque, and stays exactly as they wrote it.
 */
function newActionId(): string {
  return `action-${crypto.randomUUID()}`;
}

/** Why `−` does nothing for an action DevHub ships: the file adds to them, so one it leaves out is as shipped. */
const SHIPPED_STAYS =
  "DevHub に付属のアクションは削除できない。使わないときはオフにする。";

/** What an action says in the file, key by key. */
const KEYS = AGENT_ACTIONS.each.each.keys;

function ActionGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8.6 1.8 3.2 9.2h3.4l-1 5 5.4-7.4H7.6z" />
    </svg>
  );
}

/**
 * What DevHub says to an agent when it starts work on the person's behalf.
 *
 * A list of actions, one to a row, with the wording on the right. They are the
 * person's own — "work on it", "review it" — and they are a list rather than a
 * fixed pair because how somebody starts work is not something DevHub knows.
 *
 * What makes a list possible is that they all have one trigger: the Issue flow
 * asks which action to start with, so an action somebody adds here has
 * somewhere to be chosen from.
 */
export function ActionsSection({
  config,
  change,
}: {
  readonly config: Config;
  readonly change: ApplyEdits;
}) {
  useSettingShown("agent_actions");
  /**
   * The actions in tree order: by trigger, then in each trigger's own order.
   *
   * The heading is drawn from the entries, so a trigger nobody has an action
   * for has no branch. That is not a gap: `+` adds beside what is selected and
   * the Trigger popup moves it, so putting the first push action somewhere is
   * two controls that already exist rather than a branch that has to be
   * selectable — and there is one inspector, which a selectable branch would
   * have nothing to put in.
   */
  const actions = ACTION_TRIGGERS.flatMap((trigger) =>
    config.agent_actions.filter((action) => action.trigger === trigger),
  );
  const {
    selected,
    form,
    select,
    entry: action,
    replace,
    insert,
    remove,
  } = useEntries("agent_actions", actions, change);
  const shipped = BUILT_IN_ACTIONS.some((one) => one.id === action?.id);
  const unfilled =
    action === undefined ? [] : unfilledIn(action.template, action.trigger);
  // Which branch `+` adds to: the trigger of whatever is selected. The tree has
  // no selectable branches, so the selected leaf is the only thing that can say
  // which branch is being worked in.
  const trigger: AgentActionTrigger = action?.trigger ?? "issue";

  const row =
    action &&
    entryRows(KEYS, action, replace, ({ display_name }) =>
      textProblem(KEYS.display_name, display_name),
    );

  return (
    <Collection
      label="Agent Action"
      entries={actions.map((item) => ({
        key: item.id,
        title: item.enabled
          ? item.display_name
          : `${item.display_name}（オフ）`,
        // The first line of the wording, which tells two actions apart at a
        // glance far better than their names do.
        note: item.template.split("\n")[0],
        glyph: <ActionGlyph />,
        group: TRIGGER_NAMES[item.trigger],
      }))}
      selected={selected}
      form={form}
      onSelect={select}
      addLabel="アクションを追加"
      onAdd={() => {
        const id = newActionId();
        // At the end of its own group, which is where a new button appears in
        // the row it will be drawn in — not at the end of a list whose order
        // spans four different triggers.
        const last = actions.map((item) => item.trigger).lastIndexOf(trigger);
        const at = last === -1 ? actions.length : last + 1;
        insert(
          at,
          actionOf(trigger, id, {
            display_name: "新しいアクション",
            template: `{{${ACTION_VARIABLES[trigger][0]}}}\n`,
            enabled: true,
          }),
        );
      }}
      removeLabel="アクションを削除"
      removable={!shipped}
      whyKept={SHIPPED_STAYS}
      onRemove={remove}
      reset={<ResetLink />}
      moves={(direction) => {
        if (selected === undefined) return undefined;
        const target = selected + direction;
        // Only within the group. An action dragged from "commit" into "push"
        // would be a different action, not the same one moved, and the tree
        // would have silently rewritten what fires it.
        if (actions[target]?.trigger !== trigger) return undefined;
        return () => {
          const next = [...actions];
          const [moved] = next.splice(selected, 1);
          if (moved) next.splice(target, 0, moved);
          change(listEdits(["agent_actions"], actions, next));
        };
      }}
      empty={{
        title: "Agent Action がありません",
        message: "Issue の着手時や Smart Buttons で送る文面を追加する。",
      }}
    >
      {action && row ? (
        <>
          <Group heading="アクション">
            {row("display_name", {
              to: (name) => ({ ...action, display_name: name }),
            })}
            <Row label="トリガー">
              <Popup
                label="Agent Action のトリガー"
                value={action.trigger}
                options={ACTION_TRIGGERS.map(
                  (one) => [one, TRIGGER_NAMES[one]] as const,
                )}
                onChange={(next) => {
                  // An action moved onto a Smart Button trigger is drawn as
                  // one unless it already said otherwise there; moved onto the
                  // Issue flow, it has no button to draw.
                  replace({
                    ...action,
                    trigger: next,
                    button:
                      isSmartButtonTrigger(next) &&
                      (!isSmartButtonTrigger(action.trigger) || action.button),
                  });
                }}
              />
            </Row>
            {/* Per action, because whether a sentence is worth re-reading is a
                property of the sentence. Off means the wording goes straight to
                the agent the moment its prompt settles; on means it is put on
                screen first and nothing is sent until it is confirmed. */}
            {row("confirm_before_send")}
            {/* Whether the pane offers it unasked. The Agent actions sheet
                lists it either way; this is only about the button. */}
            {isSmartButtonTrigger(action.trigger) ? row("button") : null}
            {/* How an action DevHub ships is taken away. Deleting it from the
                file no longer means anything — built-ins are merged in by id,
                which is what stops a configuration written today from losing an
                action DevHub adds next month — so "gone" is said out loud. */}
            {row(
              "enabled",
              shipped
                ? { help: `${SHIPPED_STAYS}${KEYS.enabled.row.help}` }
                : {},
            )}
          </Group>

          <Group
            heading={KEYS.template.row.label}
            // Which names are filled depends on what fires this action, so the
            // ones it fills are listed, and one in the message that only
            // another trigger fills is named: it would be a hole.
            note={`${variablesSaid(
              ACTION_VARIABLES[action.trigger],
            )} は送信時に置き換える。${
              unfilled.length === 0
                ? ""
                : `${variablesSaid(unfilled)} はこのトリガーでは値がなく、送信前に確認する。`
            } $name で始まる行はスキルとして送る。`}
          >
            <WideRow>
              <TextArea
                label={KEYS.template.row.name}
                value={action.template}
                // The wording DevHub ships for *this* action, so an emptied
                // message shows what it would go back to rather than what the
                // Issue flow's would.
                placeholder={
                  BUILT_IN_ACTIONS.find((built) => built.id === action.id)
                    ?.template ?? DEFAULT_ACTION_TEMPLATE
                }
                onCommit={(template) => {
                  replace({ ...action, template });
                }}
              />
            </WideRow>
          </Group>
        </>
      ) : null}
    </Collection>
  );
}
