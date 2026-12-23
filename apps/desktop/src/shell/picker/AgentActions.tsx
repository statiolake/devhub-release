/**
 * "Say something to this agent": which of the configured actions to send.
 *
 * `Cmd+Q A`: *every* enabled action under every trigger, in the order
 * Settings arranges them.
 *
 * What happens after the choice is not this sheet's business. It runs
 * `runAgentAction`, the one way an action is said to an Agent, so the wording still goes through the
 * review the action asks for (`confirm_before_send`), still fills in its
 * variables, and still waits for the agent's screen to settle. A second path
 * that queued text directly would be a second answer to "does this get looked
 * at first", and one of the two answers would eventually be wrong.
 */

import { agentById } from "../../model/snapshotReading";
import { useState } from "react";
import { useReading } from "../useReading";
import type { AgentActionWire } from "../../ipc/agentActions";
import { TRIGGER_NAMES } from "../../model/agentActions";
import { settingsPath } from "../../model/menuPath";
import { Picker, type PickerItem } from "../components/shell/Picker";
import { usePicker } from "./PickerContext";
import { searchText } from "../../model/fuzzy";

export interface AgentActionsProps {
  readonly agentId: string;
  readonly onDismiss: () => void;
}

export function AgentActions({ agentId, onDismiss }: AgentActionsProps) {
  const { agentActions, runAgentAction, state } = usePicker();
  const [actions, setActions] = useState<readonly AgentActionWire[]>();
  const { failure } = useReading(agentActions, setActions);

  const agent =
    state.status === "ready" ? agentById(state.snapshot, agentId) : undefined;

  const items: readonly PickerItem[] = (actions ?? []).map(
    (action): PickerItem => ({
      id: action.id,
      label: action.displayName,
      // What fires it ordinarily, so a list that mixes all four triggers still
      // says which button each row is the keyboard version of.
      detail: TRIGGER_NAMES[action.trigger],
      searchText: searchText([
        action.displayName,
        TRIGGER_NAMES[action.trigger],
      ]),
    }),
  );

  return (
    <Picker
      preview="none"
      title="エージェントに送る"
      question={
        agent
          ? `${agent.name} にどのアクションを送りますか？`
          : "このエージェントにどのアクションを送りますか？"
      }
      items={items}
      waiting={
        actions === undefined && failure === undefined
          ? "アクションの一覧を読み込み中…"
          : undefined
      }
      problem={failure}
      emptyNoMatch="一致する設定済みアクションはありません。"
      emptyNoItems={
        failure !== undefined
          ? "アクションの一覧を取得できませんでした。"
          : `Agent Action が設定されていません。${settingsPath("Actions")} で記述できます。`
      }
      onChoose={({ id }) => {
        void runAgentAction(agentId, id);
        onDismiss();
      }}
      onCancel={onDismiss}
    />
  );
}
