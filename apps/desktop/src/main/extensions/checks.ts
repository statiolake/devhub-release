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
			message: `"${manifest.name}" はシークレットのスロット "${slot}" を宣言していません`,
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
			`"${candidate.manifest.name}" は \`links\` 権限を宣言していますが、` +
			`インストール済みの "${holder.manifest.name}"（${holder.repository}）がすでに持っています。` +
			"ファイルリンクを扱える拡張機能は 1 つだけです",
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
					`"${candidate.manifest.name}" のタスク項目 ${entry.id} はキー ${entry.key} を使いますが、` +
					`インストール済みの "${other.manifest.name}"（${other.repository}）がすでに ${taken.id} に使っています。` +
					"1 つのキーで実行できるタスク項目は 1 つだけです",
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
		...checkPagePresence(manifest, config),
	];
}

/**
 * `page` says whether a right-area tab is always there: an extension whose
 * page is placed in the Editor (a buffer, shown by its command and closed
 * as a window) or that has none has no such tab, so saying it is refused.
 */
export function checkPagePresence(
	manifest: ExtensionManifest,
	config: Pick<ExtensionConfig, "page">,
): readonly ManifestProblem[] {
	if (config.page === undefined) return [];
	if (manifest.page === undefined)
		return [
			{
				path: "page",
				message: `"${manifest.name}" にはページがありません。page を削除してください`,
			},
		];
	if (manifest.page.placement === "editor")
		return [
			{
				path: "page",
				message: `"${manifest.name}" はページをエディタに置きます（コマンドで表示し、ウインドウを閉じると消えるバッファです）。page は右エリアのタブを常に置くかどうかの指定なので、削除してください`,
			},
		];
	return [];
}
