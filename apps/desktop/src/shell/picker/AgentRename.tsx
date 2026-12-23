/**
 * "Rename Agent": one line of typing, so one picker.
 *
 * It was an alert with a text field in it, which is the shape a rename has had
 * since long before there was a rule about it — and that made it a second kind
 * of sheet with its own keyboard: focus on a field rather than a list, Return
 * meaning "the default button" rather than "the row I am on", and no way for a
 * person to know which of the two they were looking at before pressing a key.
 * A line of text is a list with the pinned row that means *what I typed*; see
 * `Picker`'s docstring for why that is the whole of the rule.
 *
 * The name it already has is what the field starts with, so the caret lands
 * after it and a person who wants to append a word types one. An empty field
 * offers no row, which is the same refusal the disabled button used to be, said
 * in the vocabulary this control already has: `needsQuery` means a pinned row
 * that can only fail is not there to be taken.
 *
 * The Agent is named by its id rather than carried in the request, so the
 * sheet keeps describing the Agent as the model sees it: if it stops running
 * while the sheet is up, the sheet goes, exactly as it did when the sidebar
 * drew it.
 *
 * A refusal keeps the sheet and re-asks with what was typed still in the field,
 * the way `NewProjectSheet` does — the picker locks itself onto the row it took,
 * so re-asking is remounting it.
 */

import { agentById } from "../../model/snapshotReading";
import { useEffect, useState } from "react";
import {
  AGENT_NAME_PROBLEMS,
  agentNameProblem,
} from "../../model/agentName.js";
import { beingClosed } from "../../model/close.js";
import { Dialog } from "../components/shell/Dialog";
import { PickerProblem } from "../components/shell/PickerParts";
import { usePicker } from "./PickerContext";

export interface AgentRenameProps {
  readonly agentId: string;
  readonly onDismiss: () => void;
}

/** The pinned row that means "rename it to what is in the field". */
const RENAME_TO_TYPED = "devhub:rename-to-typed";

export function AgentRename({ agentId, onDismiss }: AgentRenameProps) {
  const { state, dispatch } = usePicker();
  /**
   * Every Agent there is, or nothing while this page is still being told.
   *
   * The picker's projection can still be in flight while the sheet
   * mounts. "I have not been told" is not "the Agent
   * is gone" — reading them as the same thing closes the sheet on the frame it
   * opens and leaves the layer up with nothing on it.
   */
  const snapshot = state.status === "ready" ? state.snapshot : undefined;
  const agent = snapshot && agentById(snapshot, agentId);

  const [failure, setFailure] = useState<string>();
  /** What was typed into the attempt that failed, so it comes back with it. */
  const [typed, setTyped] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  // An Agent that is no longer running cannot be renamed, so the question
  // stops being asked rather than standing with a row that can only fail.
  useEffect(() => {
    if (!snapshot) return;
    if (!agent || beingClosed(agent)) onDismiss();
  }, [agent, snapshot, onDismiss]);

  if (!agent) return null;

  const rename = (text: string) => {
    const trimmed = text.trim();
    const problem = agentNameProblem(trimmed);
    if (problem !== undefined) {
      setFailure(AGENT_NAME_PROBLEMS[problem]);
      setTyped(text);
      setAttempt((count) => count + 1);
      return;
    }
    void dispatch({
      type: "rename_agent",
      agentId: agent.id,
      name: trimmed,
    }).then((outcome) => {
      if (outcome) {
        onDismiss();
        return;
      }
      setFailure(
        "エージェント名を変更できませんでした。もう一度お試しください。",
      );
      setTyped(text);
      setAttempt((count) => count + 1);
    });
  };
  return (
    <Dialog
      // Re-asking is remounting: the dialog is set up once, and stops
      // listening the moment it is answered.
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
