/**
 * Which files of a Workspace's Editor a part reaches, and their names where it
 * runs (`docs/extensions.md`, "The Editor API"): the one place that is decided,
 * for the broker's every member (`ext/files`) and for the disk `editor.read`
 * reads.
 */

import type { PartRole } from "../../../../../packages/extension-api/devhub.js";
import type { PartFile, FilesSide } from "../../ipc/extensionBroker.js";
import { isWithin } from "../../model/pathWithin.js";
import { failureText } from "../../model/failure.js";
import { stripSlashes } from "../../model/pathNames.js";
import { canonicalise } from "../cli/canonical.js";
import { IDENTITY_PATH_MAP } from "../runtime/pathMap.js";
import type { WorkspacePlaces } from "../extensionHosts/hosts.js";

/** A file within a part's reach: its name in the place asked for, and where it really is on the machine. */
type Reached = Extract<PartFile, { kind: "within" }> & {
	readonly real: string;
};

export async function partFiles(
	{ info, machine, toolchain }: WorkspacePlaces,
	role: PartRole,
): Promise<
	(
		file: string,
		to: FilesSide,
	) => Promise<Reached | Extract<PartFile, { kind: "beyond" }>>
> {
	const paths = role === "toolchain" ? toolchain.paths : IDENTITY_PATH_MAP;
	const mounted = paths.binds;
	const folders = await Promise.all(
		mounted === undefined
			? [canonicalise(machine, stripSlashes(info.folder)).then((at) => at.path)]
			: mounted.map(({ source }) =>
					canonicalise(machine, source).then(
						(at) => at.path,
						// One the person may not look into holds what is really there.
						() => source,
					),
				),
	);
	const beyond = (file: string) => ({
		kind: "beyond" as const,
		why:
			mounted === undefined
				? `${file} is not in the Workspace's folder ${info.folder}, or is a link that leads out of it: in the Editor an extension reaches only the files of its Workspace's folder. For it to reach this one, the person opens the folder the file is in as a Workspace`
				: `${file} is not under a mount of the toolchain, or is a link that leads out of its mounts: in the Editor a toolchain part reaches only the files its container mounts. For it to reach this one, the person mounts the folder the file is in in the container`,
	});
	return async (file, to) => {
		// As the Editor names it, which takes a `..` for the text it is.
		const named = (to === "machine" ? paths : IDENTITY_PATH_MAP).toMachine(
			file,
		);
		const there =
			named === undefined || to === "machine"
				? named
				: paths.toToolchain(named);
		if (named === undefined || there === undefined) return beyond(file);
		let real: string;
		try {
			real = (await canonicalise(machine, named)).path;
		} catch (failure: unknown) {
			return {
				kind: "beyond",
				why: `whether ${file} is a file an extension reaches could not be told: ${failureText(failure)}`,
			};
		}
		return folders.some((folder) => isWithin(real, folder))
			? { kind: "within", file: there, real }
			: beyond(file);
	};
}
