/**
 * Which of the configured actions to send this Agent (`send_agent_action`):
 * *every* enabled action under every trigger, in the order Settings arranges
 * them. What is chosen goes the way every action goes (`runAgentAction`).
 */

import type { ModalShows } from "../../ipc/modals";
import { snapshotIn, agentById } from "../../ipc/snapshotReading";
import { useState } from "react";
import { stillRead, useReading } from "../useReading";
import type { AgentActionWire } from "../../ipc/agentActions";
import { TRIGGER_NAMES } from "../../model/agentActions";
import { settingsPath } from "../../model/menuPath";
import { Picker, type PickerItem } from "../components/shell/Picker";
import { usePicker } from "./PickerContext";
import { searchNames } from "../../model/fuzzy";

export interface AgentActionsProps extends ModalShows<"agent-actions"> {
  readonly onDismiss: () => void;
}

export function AgentActionsSheet({ agentId, onDismiss }: AgentActionsProps) {
  const { agentActions, runAgentAction, state } = usePicker();
  const [actions, setActions] = useState<readonly AgentActionWire[]>();
  const { failure } = useReading(agentActions, setActions);

  const agent = agentById(snapshotIn(state), agentId);

  const items: readonly PickerItem[] = (actions ?? []).map(
    (action): PickerItem => ({
      id: action.id,
      label: action.displayName,
      // What fires it ordinarily, so a list that mixes all four triggers still
      // says which button each row is the keyboard version of.
      detail: TRIGGER_NAMES[action.trigger],
      names: searchNames([action.displayName, TRIGGER_NAMES[action.trigger]]),
    }),
  );

  return (
    <Picker
      preview={{ kind: "none" }}
      title="エージェントに送る"
      question={`${agent ? `${agent.name} ` : "このエージェント"}にどのアクションを送りますか？`}
      items={items}
      waiting={
        stillRead(actions, { failure })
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
      onChoose={({ row }) => {
        void runAgentAction(agentId, row.id);
        onDismiss();
      }}
      onCancel={onDismiss}
    />
  );
}
