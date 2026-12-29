/**
 * What an installed extension's manifest says about the person's
 * `[extensions."owner/repo"]` and about the other extensions
 * (`docs/extensions.md`, "Settings" and "Packaging"). `model/configTables/extensions.ts`
 * checked the shape and `model/extensions/capabilities.ts`'s `checkHostGrants` the
 * `hosts`; these are the rest, which need the installed manifest (its
 * settings are the settings tree's, checked there: `extensionSettingDeclarations`). Each is a
 * pure function from facts to diagnostics, shown in the settings window.
 */

import type { ExtensionConfig } from "../../model/configTables/extensions.js";
import {
	checkHostGrants,
	parseHostGrants,
} from "../../model/extensions/capabilities.js";
import type { ExtensionManifest } from "../../model/extensions/manifest.js";
import type { ManifestProblem } from "../../model/extensions/shape.js";
import type { LockEntry } from "./lock.js";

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
			message: `"${manifest.name}" はシークレットのスロット "${slot}" を宣言していません`,
		}));
}

/**
 * Whether an extension takes file links (`links.handleFile`): a part
 * declaring the `links` capability.
 */
function holdsLinks(manifest: ExtensionManifest): boolean {
	return Object.values(manifest.parts).some(
		(part) => part?.capabilities.includes("links") === true,
	);
}

/** An installed extension another is held against (`extensionConflict`). */
export interface InstalledBeside {
	readonly entry: Pick<LockEntry, "repository">;
	readonly manifest: ExtensionManifest;
}

const ONE_OFF = "使うには、どちらかをオフにしてください";

/**
 * Why `repository` with `manifest` may not run beside `others`, naming the
 * one it clashes with, or nothing. What one extension alone may hold is here,
 * asked at an install (against every other enabled one) and at each load
 * (against those that run before it in the settings' order):
 *
 * - file links (`links.handleFile`);
 * - a task entry's `key`, pressed in the task's action area.
 */
export function extensionConflict(
	repository: string,
	manifest: ExtensionManifest,
	others: readonly InstalledBeside[],
): string | undefined {
	const rest = others.filter((other) => other.entry.repository !== repository);
	const already = (other: InstalledBeside): string =>
		`インストール済みの "${other.manifest.name}"（${other.entry.repository}）がすでに`;
	const holder = holdsLinks(manifest)
		? rest.find((other) => holdsLinks(other.manifest))
		: undefined;
	if (holder !== undefined)
		return (
			`"${manifest.name}" は \`links\` 権限を宣言していますが、` +
			`${already(holder)}持っています。` +
			`ファイルリンクを扱える拡張機能は 1 つだけです。${ONE_OFF}`
		);
	for (const entry of manifest.command?.task ?? []) {
		if (entry.key === undefined) continue;
		for (const other of rest) {
			const taken = other.manifest.command?.task.find(
				(one) => one.key === entry.key,
			);
			if (taken === undefined) continue;
			return (
				`"${manifest.name}" のタスク項目 ${entry.id} はキー ${entry.key} を使いますが、` +
				`${already(other)} ${taken.id} に使っています。` +
				`1 つのキーで実行できるタスク項目は 1 つだけです。${ONE_OFF}`
			);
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
