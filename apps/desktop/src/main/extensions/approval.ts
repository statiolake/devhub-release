/**
 * The approval question (`docs/editor-extensions.md`, "Capabilities"): the
 * first activation of a version asks once, in the quick pick, listing each
 * part's role, its `node` flags and its capabilities, the host-sensitive
 * ones of parts that may run remotely marked "not on remote hosts unless
 * granted". The answer is written to the lock (`recordApproval`), and a
 * version that asks for more than was approved asks again.
 *
 * What is approved is each part's `effectiveCapabilities` (a `ui` part's
 * server counts as `host.exec`), the set the broker checks. A bundled
 * extension is never asked (XT2: DevHub pins it).
 */

import type { QuickPickRequestWire } from "../../ipc/contract.js";
import {
	effectiveCapabilities,
	HOST_SENSITIVE,
	PART_ROLES,
	type Capability,
	type ExtensionManifest,
	type PartRole,
} from "../../ipc/extensionManifest.js";
import type { ExtensionLock, LockEntry } from "./lock.js";

export type Approved = Readonly<
	Partial<Record<PartRole, readonly Capability[]>>
>;

/** Each part's effective capabilities: what the question asks for. */
export function asked(manifest: ExtensionManifest): Approved {
	const out: Partial<Record<PartRole, readonly Capability[]>> = {};
	for (const role of PART_ROLES) {
		const part = manifest.parts[role];
		if (part !== undefined) out[role] = effectiveCapabilities(role, part);
	}
	return out;
}

/**
 * What the lock approved for this version, when it covers every part's
 * capabilities; `null` when the person must be asked (never asked, or the
 * version asks for more).
 */
export function approvedFor(
	entry: LockEntry | undefined,
	manifest: ExtensionManifest,
): Approved | null {
	const approved = entry?.approved;
	if (approved === undefined) return null;
	for (const [role, capabilities] of Object.entries(asked(manifest))) {
		const given = approved[role] ?? [];
		if (!capabilities.every((capability) => given.includes(capability))) {
			return null;
		}
	}
	return approved as Approved;
}

/** The question, as the quick pick shows it: row 0 allows. */
export function approvalQuestion(
	repository: string,
	tag: string,
	manifest: ExtensionManifest,
): QuickPickRequestWire {
	const parts = PART_ROLES.flatMap((role) => {
		const part = manifest.parts[role];
		if (part === undefined) return [];
		const capabilities = effectiveCapabilities(role, part).map((capability) =>
			role !== "ui" && HOST_SENSITIVE.has(capability)
				? `${capability} (not on remote hosts unless granted)`
				: capability,
		);
		const node = part.node;
		const flags =
			node === undefined
				? []
				: [
						...node.fs.read.map((path) => `reads ${path}`),
						...node.fs.write.map((path) => `writes ${path}`),
						...(node.exec.length > 0 ? [`runs ${node.exec.join(", ")}`] : []),
						...(node.worker ? ["starts Workers"] : []),
						...(node.net ? ["uses the network (not enforced)"] : []),
					];
		const servers = part.servers.map(
			(server) => `starts the server ${server.command.join(" ")}`,
		);
		return [
			`${role}: ${[...capabilities, ...flags, ...servers].join("; ") || "nothing beyond its own extension"}`,
		];
	});
	return {
		title: `Allow ${manifest.title} ${tag}?`,
		question: `${repository} ${tag} asks for: ${parts.join(" — ")}`,
		rows: [
			{
				label: "Allow",
				detail:
					"Recorded in the lock for this version; a version that asks for more asks again",
			},
			{
				label: "Don't allow",
				detail: "It does not run; the next use asks again",
			},
		],
	};
}

export interface ApprovalOptions {
	readonly lock: () => ExtensionLock;
	/** The quick pick: the chosen row, or -1 when dismissed. */
	readonly ask: (request: QuickPickRequestWire) => Promise<number | string>;
}

/** Asks once per version, however many activations wait on it. */
export class ExtensionApproval {
	readonly #options: ApprovalOptions;
	readonly #asking = new Map<string, Promise<Approved>>();

	constructor(options: ApprovalOptions) {
		this.#options = options;
	}

	approve(
		repository: string,
		tag: string,
		manifest: ExtensionManifest,
	): Promise<Approved> {
		const known = approvedFor(this.#options.lock().get(repository), manifest);
		if (known !== null) return Promise.resolve(known);
		const key = `${repository}@${tag}`;
		let asking = this.#asking.get(key);
		if (asking === undefined) {
			asking = this.#ask(repository, tag, manifest).finally(() =>
				this.#asking.delete(key),
			);
			this.#asking.set(key, asking);
		}
		return asking;
	}

	async #ask(
		repository: string,
		tag: string,
		manifest: ExtensionManifest,
	): Promise<Approved> {
		const chosen = await this.#options.ask(
			approvalQuestion(repository, tag, manifest),
		);
		if (chosen !== 0) {
			throw new Error(
				`${manifest.title} ${tag} was not allowed to run, so it did not start`,
			);
		}
		const approved = asked(manifest);
		this.#options.lock().recordApproval(repository, approved);
		return approved;
	}
}
