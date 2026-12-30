/** Renaming an Agent: a dialog of one line, the name it has in it to begin with. */

import { useAskedAgain } from "../components/shell/useAskedAgain";
import type { ModalShows } from "../../ipc/modals";
import { snapshotIn, agentById } from "../../ipc/snapshotReading";
import { useEffect } from "react";
import {
  AGENT_NAME_PROBLEMS,
  agentNameProblem,
} from "../../model/agentName.js";
import { beingClosed } from "../../model/close.js";
import { Dialog } from "../components/shell/Dialog";
import { PickerProblem } from "../components/shell/PickerParts";
import { usePicker } from "./PickerContext";

export interface AgentRenameProps extends ModalShows<"agent-rename"> {
  readonly onDismiss: () => void;
}

const RENAME_TO_TYPED = "devhub:rename-to-typed";

export function AgentRename({ agentId, onDismiss }: AgentRenameProps) {
  const { state, dispatch } = usePicker();
  const snapshot = snapshotIn(state);
  const agent = agentById(snapshot, agentId);

  const { attempt, problem: failure, typed, askAgain } = useAskedAgain();

  // An Agent that is no longer running cannot be renamed, so the question
  // stops being asked rather than standing with an answer that can only fail.
  useEffect(() => {
    if (!snapshot) return;
    if (!agent || beingClosed(agent)) onDismiss();
  }, [agent, snapshot, onDismiss]);

  if (!agent) return null;

  const rename = (text: string) => {
    const trimmed = text.trim();
    const problem = agentNameProblem(trimmed);
    if (problem !== undefined) {
      askAgain(AGENT_NAME_PROBLEMS[problem], text);
      return;
    }
    void dispatch({
      kind: "rename_agent",
      agentId: agent.id,
      name: trimmed,
    }).then((outcome) => {
      if (outcome) {
        onDismiss();
        return;
      }
      askAgain(
        "エージェント名を変更できませんでした。もう一度お試しください。",
        text,
      );
    });
  };
  return (
    <Dialog
      key={attempt}
      title="エージェント名を変更"
      field={{ label: "エージェント名", initial: typed ?? agent.name }}
      answers={{ default: { id: RENAME_TO_TYPED, label: "名前を変更" } }}
      note={failure ? <PickerProblem>{failure}</PickerProblem> : undefined}
      onChoose={(_id, text) => {
        rename(text);
      }}
      onCancel={onDismiss}
    />
  );
}
