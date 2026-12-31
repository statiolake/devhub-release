import type { ExtensionKey } from "../../model/extensionKey.js";
import type { ExtensionConfig } from "../../model/configTables/extensions.js";
import {
	checkHostGrants,
	parseHostGrants,
} from "../../model/extensions/capabilities.js";
import type { ExtensionManifest } from "../../model/extensions/manifest.js";
import type { ManifestProblem } from "../../model/extensions/shape.js";
import type { LockEntry } from "./lock.js";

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

function holdsLinks(manifest: ExtensionManifest): boolean {
	return Object.values(manifest.parts).some(
		(part) => part?.capabilities.includes("links") === true,
	);
}

export interface InstalledBeside {
	readonly entry: Pick<LockEntry, "repository">;
	readonly manifest: ExtensionManifest;
}

const ONE_OFF = "使うには、どちらかをオフにしてください";

/**
 * Why `repository` with `manifest` may not run beside `others`, naming the one
 * it clashes with; nothing when it may.
 */
export function extensionConflict(
	repository: ExtensionKey,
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

export function checkExtensionConfig(
	manifest: ExtensionManifest,
	config: ExtensionConfig,
): readonly ManifestProblem[] {
	return [
		...checkSecretSlots(manifest, config.secrets),
		...checkHostGrants(manifest, parseHostGrants(config.hosts).grants),
	];
}
