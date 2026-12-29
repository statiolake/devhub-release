/**
 * An escalation's own folder, `<userData>/devhub/escalations/<id>/`: the
 * pictures its body names and the files a command attached, copied there from
 * the open Workspaces and the orchestrator's folder, and how many it holds.
 *
 * What may be copied and how a body is pointed at the copies is
 * `orchestrator/escalationFiles.ts` and `orchestrator/attachments.ts`.
 */

import type { EscalationId } from "../../model/orchestrationIds.js";
import { isMissing } from "../../model/isMissing.js";
import { ownDirectory } from "../../model/profile.js";
import { readdirSync } from "node:fs";
import { type AgentId } from "../../model/ids.js";
import { THIS_MACHINE, rootHere } from "../../model/machineId.js";
import { rootsOn } from "./openNamed.js";
import type { AppModel } from "../../model/appModel.js";
import { importEscalationFiles } from "../orchestrator/escalationFiles.js";
import { pictureFolder, picturesOf } from "../orchestrator/personPictures.js";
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

	#folder(id: EscalationId): string {
		return pictureFolder(ownDirectory(this.#ports.userDataPath), {
			kind: "escalation",
			id,
		});
	}

	/**
	 * What an escalation's relative paths are relative to: its workspace,
	 * else its first agent's, else the orchestrator's folder.
	 */
	#base(agents: readonly AgentId[]): string | undefined {
		const model = this.#ports.model();
		const folder = agents
			.map((id) => rootHere(model.workspaceForAgent(id)))
			.find((one) => one !== undefined);
		return folder ?? this.#ports.orchestratorFolder();
	}

	/**
	 * The body with the local images it names copied into the escalation's
	 * own folder and pointed at (`orchestrator/escalationFiles.ts`), from
	 * the open Workspaces or the orchestrator's folder only.
	 */
	withFiles(
		markdown: string,
		id: EscalationId,
		agents: readonly AgentId[],
		attachments: readonly AttachmentFile[] = [],
	): string {
		const roots = rootsOn(this.#ports.model(), THIS_MACHINE);
		const orchestratorRoot = this.#ports.orchestratorFolder();
		const folder = this.#folder(id);
		// `--attach`: the bytes the command sent, from whichever machine it
		// ran on, placed where the body names them, else under it
		// (`orchestrator/attachments.ts`). First, so a name it holds is not
		// looked up among the Workspace's files.
		const placed = placeEscalationAttachments(markdown, folder, attachments);
		return importEscalationFiles(placed, {
			storeRoot: picturesOf(
				ownDirectory(this.#ports.userDataPath),
				"escalation",
			),
			folder,
			baseDir: this.#base(agents),
			allowedRoots:
				orchestratorRoot === undefined ? roots : [...roots, orchestratorRoot],
		}).markdown;
	}

	/** How many files escalation `id`'s folder holds (its attachments): none read. */
	fileCount(id: EscalationId): number {
		try {
			return readdirSync(this.#folder(id)).length;
		} catch (error: unknown) {
			// No folder: nothing was attached.
			if (isMissing(error)) return 0;
			throw error;
		}
	}
}
