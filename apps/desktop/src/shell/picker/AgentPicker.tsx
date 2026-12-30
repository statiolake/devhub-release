/**
 * New Agent: the question which agent (`AgentProfilePicker`), of a Workspace
 * that is open. `FolderAgentPicker` is the same question of a folder by its
 * path, before it is opened as anything (Assign Issue).
 */

import type { ModalShows } from "../../ipc/modals";
import { NEW_AGENT_LABEL } from "../../model/agentProfile";
import { snapshotIn, workspaceById } from "../../ipc/snapshotReading";
import type { RequestedLocation } from "../../model/location";
import type { WorkspaceWire } from "../../ipc/appShell";
import { usePicker } from "./PickerContext";
import {
  AgentProfilePicker,
  type AgentProfilePickerProps,
} from "../components/shell/AgentProfilePicker";

export interface AgentPickerProps extends ModalShows<"agent-picker"> {
  readonly onDismiss: () => void;
}

export function AgentPicker({ workspaceId, onDismiss }: AgentPickerProps) {
  const { dispatch, state } = usePicker();
  const workspace = workspaceById(snapshotIn(state), workspaceId);

  return (
    <FolderAgentPicker
      title={NEW_AGENT_LABEL}
      // Until the projection has arrived there is no folder to read, and the
      // New rows are the whole of the answer.
      place={workspace === undefined ? undefined : placeOf(workspace)}
      // Another worktree's session goes on in its own Workspace.
      onResumedElsewhere={onDismiss}
      onChoose={(choice) => {
        void dispatch({
          kind: "create_agent",
          workspaceId,
          profileId: choice.profileId,
          ...(choice.resume === undefined ? {} : { resume: choice.resume }),
        });
        onDismiss();
      }}
      onCancel={onDismiss}
    />
  );
}

export interface FolderAgentPickerProps
  extends Pick<
    AgentProfilePickerProps,
    | "title"
    | "step"
    | "failure"
    | "onOpenEditor"
    | "onResumedElsewhere"
    | "onChoose"
    | "onCancel"
  > {
  /** The folder the agent will run in: a Workspace's root, or one not yet opened as one. */
  readonly place: RequestedLocation | undefined;
}

/**
 * One question with one wording: an Issue changes what the agent is told after
 * it starts, not what starting one looks like.
 */
export function FolderAgentPicker({
  title,
  place,
  step,
  failure,
  onOpenEditor,
  onResumedElsewhere,
  onChoose,
  onCancel,
}: FolderAgentPickerProps) {
  return (
    <AgentProfilePicker
      title={title}
      question={undefined}
      step={step}
      hint="エージェントはこのフォルダで起動します。"
      failure={failure}
      sessionsIn={place}
      onThisMachine={place?.kind === "local"}
      preview="sessions"
      onOpenEditor={onOpenEditor}
      onResumedElsewhere={onResumedElsewhere}
      onChoose={onChoose}
      onCancel={onCancel}
    />
  );
}

/** Where a Workspace is: its folder, on its machine. */
function placeOf(workspace: WorkspaceWire): RequestedLocation {
  return { ...workspace.location, path: workspace.root };
}
