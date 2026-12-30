import type { WorkspaceId } from "../../../model/ids.js";
import type { MachineFolder } from "../../../model/machineId.js";
import type { TellCall } from "./call.js";
import type { TellPorts, TellWorkspace } from "./ports.js";

/** `workspace` is undefined when it is no longer open. */
export async function openForCaller(
	ports: Pick<TellPorts, "openWorkspace" | "workspaces">,
	call: TellCall,
	at: MachineFolder,
	branch: string | undefined,
	folderName: string | undefined,
): Promise<{
	readonly id: WorkspaceId;
	readonly workspace: TellWorkspace | undefined;
}> {
	const id = await ports.openWorkspace(
		at.root,
		at.machine,
		branch,
		call.callerIsOrchestratorSide() ? "orchestrator" : "person",
		folderName,
	);
	return { id, workspace: ports.workspaces().find((one) => one.id === id) };
}
