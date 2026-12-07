/**
 * What an installed extension's manifest says about the person's
 * `[extensions."owner/repo"]` and about the other extensions
 * (`docs/editor-extensions.md`, "Settings" and "Packaging"). `model/config.ts`
 * checked the shape and `ipc/extensionManifest.ts`'s `checkHostGrants` the
 * `hosts`; these are the rest, which need the installed manifest (its
 * settings are the settings tree's, checked there: `extensionTreeRules`). Each is a
 * pure function from facts to diagnostics, shown in the settings window.
 */

import type { ExtensionConfig } from "../../model/config.js";
import {
	checkHostGrants,
	parseHostGrants,
	type ExtensionManifest,
	type ManifestProblem,
} from "../../ipc/extensionManifest.js";

/** `secrets` against the manifest's slots: each slot named is one it declares. */
export function checkSecretSlots(
	manifest: ExtensionManifest,
	secrets: Readonly<Record<string, string>>,
): readonly ManifestProblem[] {
	const declared = new Set(manifest.secrets.map((secret) => secret.slot));
	return Object.keys(secrets)
		.filter((slot) => !declared.has(slot))
		.map((slot) => ({
			path: `secrets.${slot}`,
			message: `"${manifest.name}" declares no secret slot "${slot}"`,
		}));
}

/**
 * Whether an extension takes file links (`links.handleFile`): a part
 * declaring the `links` capability.
 */
export function holdsLinks(manifest: ExtensionManifest): boolean {
	return Object.values(manifest.parts).some(
		(part) => part?.capabilities.includes("links") === true,
	);
}

/** One installed, enabled extension, for the one-holder check. */
export interface LinkCandidate {
	/** `owner/repo`. */
	readonly repository: string;
	readonly manifest: ExtensionManifest;
}

/**
 * One `links` holder per DevHub. `candidate` is being installed; `others`
 * are every other enabled extension. Returns the sentence naming the holder it clashes with, or
 * nothing.
 */
export function linksConflict(
	candidate: LinkCandidate,
	others: readonly LinkCandidate[],
): ManifestProblem | undefined {
	if (!holdsLinks(candidate.manifest)) return undefined;
	const holder = others.find(
		(other) =>
			other.repository !== candidate.repository && holdsLinks(other.manifest),
	);
	if (holder === undefined) return undefined;
	return {
		path: "parts",
		message:
			`"${candidate.manifest.name}" declares the \`links\` capability, and ` +
			`the installed "${holder.manifest.name}" (${holder.repository}) already holds it; ` +
			"one extension takes file links",
	};
}

/**
 * One extension per task key: a `command.task` entry's `key` is pressed in
 * the task's action area, so two enabled extensions may not both take it.
 * `candidate` is being installed (or loaded after `others`, in the
 * configuration's order); the sentence names the clash, or nothing.
 */
export function taskKeyConflict(
	candidate: LinkCandidate,
	others: readonly LinkCandidate[],
): ManifestProblem | undefined {
	for (const entry of candidate.manifest.command?.task ?? []) {
		if (entry.key === undefined) continue;
		for (const other of others) {
			if (other.repository === candidate.repository) continue;
			const taken = other.manifest.command?.task.find(
				(one) => one.key === entry.key,
			);
			if (taken === undefined) continue;
			return {
				path: "command.task",
				message:
					`"${candidate.manifest.name}"'s task entry ${entry.id} takes the key ${entry.key}, ` +
					`which the installed "${other.manifest.name}" (${other.repository}) already takes for ${taken.id}; ` +
					"one key runs one task entry",
			};
		}
	}
	return undefined;
}

/**
 * Everything the installed manifest says about one entry of
 * `[extensions]`, in the order the person reads them.
 */
export function checkExtensionConfig(
	manifest: ExtensionManifest,
	config: ExtensionConfig,
): readonly ManifestProblem[] {
	return [
		...checkSecretSlots(manifest, config.secrets),
		...checkHostGrants(manifest, parseHostGrants(config.hosts).grants),
	];
}
