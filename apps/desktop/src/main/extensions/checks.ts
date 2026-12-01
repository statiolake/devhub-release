/**
 * What an installed extension's manifest says about the person's
 * `[extensions."owner/repo"]` and about the other extensions
 * (`docs/editor-extensions.md`, "Settings" and "Packaging"). `model/config.ts`
 * checked the shape and `ipc/extensionManifest.ts`'s `checkHostGrants` the
 * `hosts`; these are the rest, which need the installed manifest. Each is a
 * pure function from facts to diagnostics, shown in the settings window.
 */

import type { ExtensionConfig, SettingValue } from "../../model/config.js";
import {
	checkHostGrants,
	parseHostGrants,
	type ExtensionManifest,
	type ManifestProblem,
} from "../../ipc/extensionManifest.js";

/**
 * `settings` against the manifest's declarations: every key declared, every
 * value of its declared type (`integer` is a whole number; `number` any).
 */
export function checkSettings(
	manifest: ExtensionManifest,
	settings: Readonly<Record<string, SettingValue>>,
): readonly ManifestProblem[] {
	const problems: ManifestProblem[] = [];
	for (const [key, value] of Object.entries(settings)) {
		const path = `settings.${key}`;
		const declared = manifest.settings[key];
		if (declared === undefined) {
			problems.push({
				path,
				message: `"${manifest.name}" declares no setting "${key}"`,
			});
			continue;
		}
		const fits =
			declared.type === "string"
				? typeof value === "string"
				: declared.type === "boolean"
					? typeof value === "boolean"
					: declared.type === "integer"
						? typeof value === "number" && Number.isInteger(value)
						: typeof value === "number" && Number.isFinite(value);
		if (!fits) {
			problems.push({
				path,
				message: `"${key}" is ${declared.type === "integer" ? "an integer" : `a ${declared.type}`}, not ${JSON.stringify(value)}`,
			});
		}
	}
	return problems;
}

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
	/** `owner/repo`, or a bundled extension's repository. */
	readonly repository: string;
	readonly manifest: ExtensionManifest;
	/** Bundled extensions are DevHub's own and are not the ones refused. */
	readonly bundled: boolean;
}

/**
 * One `links` holder per DevHub. `candidate` is being installed; `others`
 * are every other enabled extension, **bundled ones included** (Review
 * holds `links`). Returns the sentence naming the holder it clashes with, or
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
			`${holder.bundled ? "DevHub's bundled" : "the installed"} ` +
			`"${holder.manifest.name}" (${holder.repository}) already holds it; ` +
			"one extension takes file links",
	};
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
		...checkSettings(manifest, config.settings),
		...checkSecretSlots(manifest, config.secrets),
		...checkHostGrants(manifest, parseHostGrants(config.hosts).grants),
	];
}
