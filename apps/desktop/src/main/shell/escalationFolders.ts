/**
 * An escalation's own folder, `<userData>/devhub/escalations/<id>/`: the
 * pictures its body names and the files a command attached, copied there from
 * the open Workspaces and the orchestrator's folder, and how many it holds.
 *
 * What may be copied and how a body is pointed at the copies is
 * `orchestrator/escalationFiles.ts` and `orchestrator/attachments.ts`.
 */

import type { EscalationId } from "../../model/orchestrationIds.js";
import { isMissing } from "../../model/atomicFile.js";
import { ownDirectory } from "../../model/profile.js";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { agentId as parseAgentId } from "../../model/ids.js";
import type { AppModel } from "../../model/appModel.js";
import { importEscalationFiles } from "../orchestrator/escalationFiles.js";
import {
	placeEscalationAttachments,
	type AttachmentFile,
} from "../orchestrator/attachments.js";

export interface EscalationFoldersPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly userDataPath: string;
	/** The orchestrator's folder on this machine (`OrchestratorHome.folder`). */
	readonly orchestratorFolder: () => string | undefined;
}

export class EscalationFolders {
	readonly #ports: EscalationFoldersPorts;

	constructor(ports: EscalationFoldersPorts) {
		this.#ports = ports;
	}

	/**
	 * What an escalation's relative paths are relative to: its workspace,
	 * else its first agent's, else the orchestrator's folder.
	 */
	#base(agents: readonly string[]): string | undefined {
		const model = this.#ports.model();
		const workspace = agents
			.map((id) => model.workspaceForAgent(parseAgentId(id)))
			.find((one) => one !== undefined && one.location.kind === "local");
		return workspace?.root ?? this.#ports.orchestratorFolder();
	}

	/**
	 * The body with the local images it names copied into the escalation's
	 * own folder and pointed at (`orchestrator/escalationFiles.ts`), from
	 * the open Workspaces or the orchestrator's folder only.
	 */
	withFiles(
		markdown: string,
		id: EscalationId,
		agents: readonly string[],
		attachments: readonly AttachmentFile[] = [],
	): string {
		const roots = this.#ports
			.model()
			.workspaces.filter((one) => one.location.kind === "local")
			.map((one) => one.root as string);
		const orchestratorRoot = this.#ports.orchestratorFolder();
		const storeRoot = join(
			ownDirectory(this.#ports.userDataPath),
			"escalations",
		);
		// `--attach`: the bytes the command sent, from whichever machine it
		// ran on, placed where the body names them, else under it
		// (`orchestrator/attachments.ts`). First, so a name it holds is not
		// looked up among the Workspace's files.
		const placed = placeEscalationAttachments(
			markdown,
			join(storeRoot, String(id)),
			attachments,
		);
		return importEscalationFiles(placed, {
			storeRoot,
			id,
			baseDir: this.#base(agents),
			allowedRoots:
				orchestratorRoot === undefined ? roots : [...roots, orchestratorRoot],
		}).markdown;
	}

	/** How many files escalation `id`'s folder holds (its attachments): none read. */
	fileCount(id: EscalationId): number {
		try {
			return readdirSync(
				join(ownDirectory(this.#ports.userDataPath), "escalations", String(id)),
			).length;
		} catch (error: unknown) {
			// No folder: nothing was attached.
			if (isMissing(error)) return 0;
			throw error;
		}
	}
}
