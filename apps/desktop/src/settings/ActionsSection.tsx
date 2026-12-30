import { shippedAs } from "../model/configTables/agentActions";
import { moved } from "../model/moved";
import { firstSaid } from "../model/cutText";
import {
  ACTION_TRIGGERS,
  ACTION_VARIABLES,
  type AgentActionTrigger,
  DEFAULT_ACTION_TEMPLATE,
  isSmartButtonTrigger,
  TRIGGER_NAMES,
  unfilledIn,
  variablesSaid,
} from "../model/agentActions";
import { listEdits } from "../model/settingsChange";
import { actionOf, AGENT_ACTIONS } from "../model/configTables/agentActions";
import { Collection, useEntries } from "./Collection";
import { entryRows, textProblem, type SettingsPartProps } from "./SettingRow";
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
 * The id a new action gets, and the only place one is ever chosen. The file
 * keys the table on it, so it never changes: a changed key is a new table, and
 * the old one would stay in the file beside it.
 *
 * Prefixed because an identifier in this configuration starts with a letter
 * (`model/config.ts`, `validateId`) and a UUID may start with a digit. Nothing
 * reads the prefix.
 */
function newActionId(): string {
  return `action-${crypto.randomUUID()}`;
}

const SHIPPED_STAYS =
  "DevHub に付属のアクションは削除できない。使わないときはオフにする。";

const KEYS = AGENT_ACTIONS.each.each.keys;

function ActionGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8.6 1.8 3.2 9.2h3.4l-1 5 5.4-7.4H7.6z" />
    </svg>
  );
}

/**
 * What DevHub says to an agent when it starts work on the person's behalf: a
 * list, because how somebody starts work is not something DevHub knows.
 */
export function ActionsSection({ config, change }: SettingsPartProps) {
  useSettingShown("agent_actions");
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
  const shipped = action !== undefined && shippedAs(action.id) !== undefined;
  const unfilled =
    action === undefined ? [] : unfilledIn(action.template, action.trigger);
  // `+` adds beside what is selected: only a selected leaf can say which branch
  // is being worked in.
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
        // The first line of the wording tells two actions apart at a glance far
        // better than their names do.
        note: firstSaid(item.template),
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
        // the row it will be drawn in.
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
        // Only within the group: one moved from "commit" into "push" would be a
        // different action, its trigger silently rewritten.
        if (actions[target]?.trigger !== trigger) return undefined;
        return () => {
          const next = moved(actions, selected, target);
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
                  // An action moved onto a Smart Button trigger is drawn as one
                  // unless it already said otherwise there; moved onto the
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
            {row("confirm_before_send")}
            {isSmartButtonTrigger(action.trigger) ? row("button") : null}
            {row(
              "enabled",
              shipped
                ? { help: `${SHIPPED_STAYS}${KEYS.enabled.row.help}` }
                : {},
            )}
          </Group>

          <Group
            heading={KEYS.template.row.label}
            // A name only another trigger fills would be a hole in the message,
            // so it is named.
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
                  shippedAs(action.id)?.template ?? DEFAULT_ACTION_TEMPLATE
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
