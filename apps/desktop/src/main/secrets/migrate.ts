/**
 * `devhub --tell secrets migrate` and the command line's `migrate_secrets`
 * (`docs/secrets.md`, "Moving to references"): moves what was written
 * before secret references to them. What is left is said in the person's
 * terms, naming the window's commands, for both.
 *
 * - **The store.** Each item of the store before references (a Keychain
 *   item `devhub.<name>`, a file `<state>/secrets/<name>`) is written anew
 *   as `devhub://local/<name>`, then the old one is deleted. An item whose
 *   new place already holds the same value is only deleted; one whose new
 *   place holds another value is left where it is, and said.
 * - **The settings file**, rewritten in place through the settings writer
 *   (`updateTomlDocument`), so comments and order stay:
 *   `[claude] api_key_secret = "n"` and `api_keys = ["l"]` become
 *   `api_keys = ["devhub://local/n", "devhub://local/anthropic-api-key.l"]`;
 *   `api_key_env` goes (the key is the person's to store: said);
 *   a profile's (and `[orchestrator]`'s) `secrets = { V = "n" }` becomes
 *   `secret_env = { V = "devhub://local/n" }`; an extension's slot
 *   `secrets = { slot = "n" }` becomes `{ slot = "devhub://local/n" }`.
 *
 * It reads the file as TOML text, not as settings DevHub accepts: the
 * settings it moves are refused, so it must run while they are. Run again,
 * it finds nothing to move and changes nothing. No value is printed.
 */

import { ConfigError, rewriteConfigText } from "../../model/config.js";
import {
	devhubRef,
	MIGRATED_NAMESPACE,
	parseSecretRef,
	SAVE_CLIPBOARD_AS_SECRET,
} from "../../model/secretRef.js";
import type { SecretStore } from "./secretStore.js";

/** The settings file, as text: undefined, there is none. */
export interface SettingsText {
	read(): Promise<string | undefined>;
	write(text: string): Promise<void>;
}

export interface MigrationReport {
	/** Items moved: `devhub.<name> → devhub://local/<name>`. */
	readonly moved: readonly string[];
	/** Settings rewritten, each as `path: before → after` (never a value). */
	readonly rewritten: readonly string[];
	/** What was not moved, each saying why and what to do. */
	readonly left: readonly string[];
}

/** Where an old pooled key's label was stored (`anthropic-api-key.<label>`). */
const POOL_PREFIX = "anthropic-api-key.";

function local(name: string): string {
	return `devhub://${MIGRATED_NAMESPACE}/${name}`;
}

function isReference(text: string): boolean {
	return !("problem" in parseSecretRef(text));
}

function isTable(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Move the store's old items, then the settings' old keys. */
export async function migrateSecrets(
	store: Pick<SecretStore, "label" | "set" | "get" | "legacy">,
	settings: SettingsText,
): Promise<MigrationReport> {
	const moved: string[] = [];
	const rewritten: string[] = [];
	const left: string[] = [];
	await moveStore(store, moved, left);
	await moveSettings(settings, rewritten, left);
	return { moved, rewritten, left };
}

async function moveStore(
	store: Pick<SecretStore, "label" | "set" | "get" | "legacy">,
	moved: string[],
	left: string[],
): Promise<void> {
	const names = [...(await store.legacy.list())];
	// The file store keeps the new namespace as a directory where an old
	// item of that very name is a file: that one is moved first, its file
	// removed before the directory is made.
	const first = names.indexOf(MIGRATED_NAMESPACE);
	if (first > 0) names.unshift(...names.splice(first, 1));
	for (const name of names) {
		const old = `devhub.${name}`;
		const ref = devhubRef(MIGRATED_NAMESPACE, name);
		try {
			const value = await store.legacy.get(name);
			if (value === undefined) continue;
			const there = await store.get(ref).catch(() => undefined);
			if (there !== undefined && there !== value) {
				left.push(
					`${old} は移しませんでした: ${ref.uri} にはすでに別の値があります。どちらを使うか決めて、使わないほうを${store.label === "Keychain" ? `キーチェーンアクセスで消してください (${ref.uri} も ${old} も、その名前の項目です)` : `DevHub のデータのフォルダから消してください (${ref.uri} は secrets/${ref.namespace}/${ref.name}、${old} は secrets/${name})`}。`,
				);
				continue;
			}
			if (there === undefined) {
				if (name === MIGRATED_NAMESPACE && store.label === "file") {
					await store.legacy.delete(name);
					await store.set(ref, value).catch((failure: unknown) => {
						throw new Error(
							`${old} を消したあと ${ref.uri} に書けませんでした (${failure instanceof Error ? failure.message : String(failure)})。値をコピーして、コマンドラインの「${SAVE_CLIPBOARD_AS_SECRET}」で ${ref.uri} にもう一度保存してください。`,
						);
					});
				} else await store.set(ref, value);
			}
			await store.legacy.delete(name);
			moved.push(`${old} → ${ref.uri}`);
		} catch (failure: unknown) {
			left.push(
				`${old} は移せませんでした: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
		}
	}
}

async function moveSettings(
	settings: SettingsText,
	rewritten: string[],
	left: string[],
): Promise<void> {
	const text = await settings.read();
	if (text === undefined) return;
	let next: string | undefined;
	try {
		next = rewriteConfigText(text, (document) => {
			moveClaude(document, rewritten, left);
			const profiles = document.agent_profiles;
			if (Array.isArray(profiles))
				profiles.forEach((profile: unknown, index) => {
					if (isTable(profile))
						moveSecretEnv(
							profile,
							`agent_profiles[${String(index)}]`,
							rewritten,
						);
				});
			if (isTable(document.orchestrator))
				moveSecretEnv(document.orchestrator, "orchestrator", rewritten);
			if (isTable(document.extensions))
				for (const [name, extension] of Object.entries(document.extensions)) {
					if (!isTable(extension) || !isTable(extension.secrets)) continue;
					for (const [slot, value] of Object.entries(extension.secrets)) {
						if (typeof value !== "string" || isReference(value)) continue;
						extension.secrets[slot] = local(value);
						rewritten.push(
							`extensions.${JSON.stringify(name)}.secrets.${slot}: ${JSON.stringify(value)} → ${JSON.stringify(local(value))}`,
						);
					}
				}
			return rewritten.length > 0;
		});
	} catch (error: unknown) {
		if (!(error instanceof ConfigError)) throw error;
		left.push(
			"設定ファイルは TOML として読めないため、書き換えませんでした。設定ウィンドウで直してから (読めない箇所はそこに出ます)、もう一度実行してください。",
		);
		return;
	}
	if (next !== undefined) await settings.write(next);
}

function moveClaude(
	document: Record<string, unknown>,
	rewritten: string[],
	left: string[],
): void {
	const claude = document.claude;
	if (!isTable(claude)) return;
	const secret = claude.api_key_secret;
	const keys = Array.isArray(claude.api_keys) ? claude.api_keys : [];
	const labels = keys.filter(
		(key): key is string => typeof key === "string" && !isReference(key),
	);
	if (typeof secret === "string" || labels.length > 0) {
		const next = [
			...(typeof secret === "string" ? [local(secret)] : []),
			...keys.map((key) =>
				typeof key === "string" && !isReference(key)
					? local(`${POOL_PREFIX}${key}`)
					: key,
			),
		].filter((key, index, all) => all.indexOf(key) === index);
		if (typeof secret === "string") {
			delete claude.api_key_secret;
			rewritten.push(
				`claude.api_key_secret: ${JSON.stringify(secret)} → api_keys`,
			);
		}
		rewritten.push(
			`claude.api_keys: ${JSON.stringify(keys)} → ${JSON.stringify(next)}`,
		);
		claude.api_keys = next;
	}
	if (typeof claude.api_key_env === "string") {
		const variable = claude.api_key_env;
		delete claude.api_key_env;
		rewritten.push(`claude.api_key_env: ${JSON.stringify(variable)} → (削除)`);
		left.push(
			`claude.api_key_env (${variable}) は消しました。DevHub は API キーを環境変数から読みません。キーをコピーして、コマンドラインの「${SAVE_CLIPBOARD_AS_SECRET}」で ${local("anthropic-api-key")} に保存し、[claude] api_keys に "${local("anthropic-api-key")}" を書いてください。`,
		);
	}
}

/** A table's old `secrets = { V = "n" }`, into its `secret_env` as references. */
function moveSecretEnv(
	table: Record<string, unknown>,
	path: string,
	rewritten: string[],
): void {
	const secrets = table.secrets;
	if (!isTable(secrets)) return;
	const secretEnv = isTable(table.secret_env) ? table.secret_env : {};
	for (const [variable, name] of Object.entries(secrets)) {
		if (typeof name !== "string") continue;
		const ref = isReference(name) ? name : local(name);
		secretEnv[variable] = ref;
		rewritten.push(
			`${path}.secrets.${variable}: ${JSON.stringify(name)} → secret_env.${variable} = ${JSON.stringify(ref)}`,
		);
	}
	delete table.secrets;
	table.secret_env = secretEnv;
}

/** The report in words, for the CLI and the command's notice: what moved, what was rewritten, what is left. */
export function migrationWords(report: MigrationReport): string {
	const lines: string[] = [];
	if (report.moved.length > 0)
		lines.push("保存先で移したもの:", ...report.moved.map((one) => `  ${one}`));
	if (report.rewritten.length > 0)
		lines.push(
			"設定ファイルで書き換えたもの:",
			...report.rewritten.map((one) => `  ${one}`),
		);
	if (report.left.length > 0)
		lines.push("残っているもの:", ...report.left.map((one) => `  ${one}`));
	return lines.length === 0
		? "移すものはありませんでした: 保存先にも設定ファイルにも、参照より前の形は残っていません。"
		: lines.join("\n");
}
