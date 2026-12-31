/**
 * An escalation's own folder: the pictures its body names and the files a
 * command attached, copied there.
 *
 * What may be copied and how a body is pointed at the copies is
 * `orchestrator/escalationFiles.ts` and `orchestrator/attachments.ts`.
 */

import type { EscalationNumber } from "../../model/orchestrationNumbers.js";
import type { AgentId } from "../../model/ids.js";
import { isMissing } from "../../model/isMissing.js";
import { ownDirectory } from "../../model/profile.js";
import { readdirSync } from "node:fs";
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
	readonly model: () => AppModel;
	readonly userDataPath: string;
	readonly orchestratorFolder: () => string | undefined;
}

export class EscalationFolders {
	readonly #ports: EscalationFoldersPorts;

	constructor(ports: EscalationFoldersPorts) {
		this.#ports = ports;
	}

	#folder(number: EscalationNumber): string {
		return pictureFolder(ownDirectory(this.#ports.userDataPath), {
			kind: "escalation",
			number,
		});
	}

	/**
	 * What an escalation's relative paths are relative to: the folder of the first
	 * of its agents whose Workspace is on this machine, else the orchestrator's.
	 */
	#base(agentIds: readonly AgentId[]): string | undefined {
		const model = this.#ports.model();
		const folder = agentIds
			.map((id) => rootHere(model.workspaceForAgent(id)))
			.find((one) => one !== undefined);
		return folder ?? this.#ports.orchestratorFolder();
	}

	/**
	 * `markdown` with its files copied into the escalation's folder. A path in
	 * it is taken only from an open Workspace on this machine or from the
	 * orchestrator's folder: an Agent wrote it, and it may name any file.
	 */
	withFiles(
		markdown: string,
		number: EscalationNumber,
		agentIds: readonly AgentId[],
		attachments: readonly AttachmentFile[] = [],
	): string {
		const roots = rootsOn(this.#ports.model(), THIS_MACHINE);
		const orchestratorRoot = this.#ports.orchestratorFolder();
		const folder = this.#folder(number);
		// `--attach`: the bytes the command sent, from whichever machine it ran on.
		// First, so a name it holds is not looked up among the Workspace's files.
		const placed = placeEscalationAttachments(markdown, folder, attachments);
		return importEscalationFiles(placed, {
			storeRoot: picturesOf(
				ownDirectory(this.#ports.userDataPath),
				"escalation",
			),
			folder,
			baseDir: this.#base(agentIds),
			allowedRoots:
				orchestratorRoot === undefined ? roots : [...roots, orchestratorRoot],
		}).markdown;
	}

	fileCount(number: EscalationNumber): number {
		try {
			return readdirSync(this.#folder(number)).length;
		} catch (error: unknown) {
			if (isMissing(error)) return 0;
			throw error;
		}
	}
}
