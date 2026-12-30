/**
 * Moves what was written before secret references to them (`docs/secrets.md`,
 * "Moving to references"). No value is printed.
 *
 * The settings file is read as TOML text, not as settings DevHub accepts: the
 * settings it moves are refused, so it must run while they are.
 */

import { listIn } from "../../model/record.js";
import { CLAUDE } from "../../model/configTables/claude.js";
import { refusedKeysOf } from "../../model/configTables/declare.js";
import { SETTINGS_FILE } from "../../model/configTables/index.js";
import { SECRETS_MOVED } from "../../model/configTables/names.js";
import { valuePlaces, secretPlaces } from "../../model/configTables/places.js";
import { ConfigError } from "../../model/configError.js";
import { rewriteConfigText } from "../../model/configWriting.js";
import {
	devhubRef,
	DEFAULT_NAMESPACE,
	parseSecretRef,
	SECRETS_PAGE,
	NOT_SHOWN,
	DEVHUB_FORM,
} from "../../model/secretRef.js";
import { type StoreToMove, LEGACY_PREFIX } from "./secretStore.js";
import { Refusal } from "../../model/refusal.js";
import { spelled, holderIn } from "../../model/tomlPath.js";
import { isTable } from "../../model/tomlValue.js";
import { failureReason } from "../failureReason.js";

/** Undefined: there is no settings file. */
export interface SettingsText {
	read(): Promise<string | undefined>;
	write(text: string): Promise<void>;
}

export interface MigrationReport {
	readonly moved: readonly string[];
	readonly rewritten: readonly string[];
	readonly left: readonly string[];
}

const OLD_SECRETS = refusedKeysOf(SETTINGS_FILE).filter(
	([, one]) => one === SECRETS_MOVED,
);

/** Where an old pooled key's label was stored (`anthropic-api-key.<label>`). */
const POOL_PREFIX = "anthropic-api-key.";

/**
 * Where the file store's old item named `local` is while it moves: its new
 * place is a folder of that very name, so the old file goes before the new
 * one can be written, and the value waits here meanwhile.
 */
const STAND_IN = devhubRef(`${DEFAULT_NAMESPACE}.moving`, DEFAULT_NAMESPACE);

function local(name: string): string {
	return devhubRef(DEFAULT_NAMESPACE, name).uri;
}

function isReference(text: string): boolean {
	return parseSecretRef(text).kind === "ok";
}

type MigratedStore = Pick<
	StoreToMove,
	"label" | "set" | "get" | "delete" | "list" | "legacy"
>;

export async function migrateSecrets(
	store: MigratedStore,
	settings: SettingsText,
): Promise<MigrationReport> {
	const moved: string[] = [];
	const rewritten: string[] = [];
	const left: string[] = [];
	await moveStore(store, moved, left);
	await moveSettings(settings, await namesOf(store), { rewritten, left });
	return { moved, rewritten, left };
}

const notMoved = (old: string, failure: unknown) =>
	`${old} は移せませんでした: ${failureReason(failure, `${old} was not moved`)}`;

async function moveStore(
	store: MigratedStore,
	moved: string[],
	left: string[],
): Promise<void> {
	// Before the others: until it has moved, none of them has a place to go.
	const files = store.label === "file";
	if (files) await moveNamesake(store, moved, left);
	for (const name of await store.legacy.list()) {
		if (files && name === DEFAULT_NAMESPACE) continue;
		const old = `${LEGACY_PREFIX}${name}`;
		const ref = devhubRef(DEFAULT_NAMESPACE, name);
		try {
			const value = await store.legacy.get(name);
			if (value === undefined) continue;
			const there = await store.get(ref);
			if (there !== undefined && there !== value) {
				left.push(
					`${old} は移しませんでした: ${ref.uri} にはすでに別の値があります。どちらを使うか決めて、使わないほうを${store.label === "Keychain" ? `キーチェーンアクセスで消してください（${ref.uri} も ${old} も、その名前の項目です）` : `DevHub のデータのフォルダから消してください（${ref.uri} は secrets/${ref.namespace}/${ref.name}、${old} は secrets/${name}）`}。`,
				);
				continue;
			}
			if (there === undefined) await store.set(ref, value);
			await store.legacy.delete(name);
			moved.push(`${old} → ${ref.uri}`);
		} catch (failure: unknown) {
			left.push(notMoved(old, failure));
		}
	}
}

/**
 * Move the file store's old item named `local` by way of `STAND_IN`: each
 * place written before the one before it goes. One a run left at its
 * stand-in is moved on from there.
 */
async function moveNamesake(
	store: MigratedStore,
	moved: string[],
	left: string[],
): Promise<void> {
	const name = DEFAULT_NAMESPACE;
	const old = `${LEGACY_PREFIX}${name}`;
	const ref = devhubRef(DEFAULT_NAMESPACE, name);
	try {
		// Once moved, a folder is there: only a file is the old item.
		const value = (await store.legacy.has(name))
			? await store.legacy.get(name)
			: undefined;
		if (value !== undefined) {
			await store.set(STAND_IN, value);
			await store.legacy.delete(name);
		}
		const waiting = value ?? (await store.get(STAND_IN));
		if (waiting === undefined) return;
		const there = await store.get(ref);
		if (there !== undefined && there !== waiting) {
			left.push(
				`${old} は移し終えていません: ${ref.uri} にはすでに別の値があります。${old} の値は ${STAND_IN.uri} にあります。どちらを使うか決めて、使わないほうを${SECRETS_PAGE}で削除してください。`,
			);
			return;
		}
		if (there === undefined)
			await store.set(ref, waiting).catch((failure: unknown) => {
				throw new Refusal(
					`${ref.uri} was not written: ${failureReason(failure, "the store refused it")}. Its value is kept at ${STAND_IN.uri}; run it again.`,
					`${ref.uri} に書けませんでした。値は ${STAND_IN.uri} に残っています。もう一度実行すると、続きから移します。`,
				);
			});
		await store.delete(STAND_IN);
		moved.push(`${old} → ${ref.uri}`);
	} catch (failure: unknown) {
		left.push(notMoved(old, failure));
	}
}

/** The names of the store's items, moved or, where one could not be, not. */
async function namesOf(store: MigratedStore): Promise<ReadonlySet<string>> {
	const moved = await store.list(DEFAULT_NAMESPACE);
	return new Set([
		...moved.map(({ name }) => name),
		...(await store.legacy.list()),
	]);
}

type SettingsMoved = Record<
	keyof Pick<MigrationReport, "rewritten" | "left">,
	string[]
>;

async function moveSettings(
	settings: SettingsText,
	named: ReadonlySet<string>,
	told: SettingsMoved,
): Promise<void> {
	const text = await settings.read();
	if (text === undefined) return;
	// Said once there is a text it was done in.
	const done: SettingsMoved = { rewritten: [], left: [] };
	let next: string | undefined;
	try {
		next = rewriteConfigText(text, (document) => {
			moveClaude(document, done);
			for (const [at] of OLD_SECRETS)
				for (const { value, path } of valuePlaces(document, at.slice(0, -1)))
					if (isTable(value)) moveSecretEnv(value, spelled(path), done);
			moveNames(document, named, done);
			return done.rewritten.length > 0;
		});
	} catch (error: unknown) {
		if (!(error instanceof Refusal)) throw error;
		told.left.push(
			error instanceof ConfigError
				? "設定ファイルは TOML として読めないため、書き換えませんでした。設定ウインドウで直してから（読めない箇所はそこに出ます）、もう一度実行してください。"
				: failureReason(error, "the settings file was not rewritten"),
		);
		return;
	}
	if (next !== undefined) await settings.write(next);
	told.rewritten.push(...done.rewritten);
	told.left.push(...done.left);
}

/**
 * Each name of the store (`named`) where a reference is taken. Anything else
 * there may be a key in plain text: it is left, and said without what it is.
 */
function moveNames(
	document: Record<string, unknown>,
	named: ReadonlySet<string>,
	told: SettingsMoved,
): void {
	for (const { path, value } of secretPlaces(document)) {
		if (isReference(value)) continue;
		if (!named.has(value)) {
			told.left.push(
				`${spelled(path)} は移しませんでした: 参照でも、DevHub の保存先にある名前でもありません${NOT_SHOWN}。キーなら${SECRETS_PAGE}で登録し、設定にはその参照（${DEVHUB_FORM}）を書いてください。`,
			);
			continue;
		}
		const holder = holderIn(document, path)!;
		holder[path[path.length - 1]!] = local(value);
		told.rewritten.push(
			`${spelled(path)}: ${JSON.stringify(value)} → ${JSON.stringify(local(value))}`,
		);
	}
}

function moveClaude(
	document: Record<string, unknown>,
	told: SettingsMoved,
): void {
	const { rewritten } = told;
	const claude = document.claude;
	if (!isTable(claude)) return;
	const secret = claude.api_key_secret;
	const keys = listIn(claude.api_keys);
	const isLabel = (key: unknown): key is string =>
		typeof key === "string" && !isReference(key);
	const labels = keys.filter(isLabel);
	if (typeof secret === "string" || labels.length > 0) {
		const next = [
			...(typeof secret === "string" ? [local(secret)] : []),
			...keys.map((key) =>
				isLabel(key) ? local(`${POOL_PREFIX}${key}`) : key,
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
		rewritten.push(`claude.api_key_env: ${JSON.stringify(variable)} →（削除）`);
		told.left.push(
			`claude.api_key_env（${variable}）は消しました。${CLAUDE.keys.api_key_env.removed}`,
		);
	}
}

function moveSecretEnv(
	table: Record<string, unknown>,
	path: string,
	told: SettingsMoved,
): void {
	const { left } = told;
	const secrets = table.secrets;
	if (!isTable(secrets)) return;
	const secretEnv = table.secret_env ?? {};
	if (!isTable(secretEnv)) {
		left.push(
			`${path}.secrets は移しませんでした: ${path}.secret_env が表（{ 変数 = "参照" }）ではありません。secret_env を直してから、もう一度実行してください。`,
		);
		return;
	}
	const staying: Record<string, unknown> = {};
	for (const [variable, name] of Object.entries(secrets)) {
		if (typeof name !== "string") {
			staying[variable] = name;
			left.push(
				`${path}.secrets.${variable} は移しませんでした: シークレットの名前（文字列）ではありません。使うシークレットを ${path}.secret_env.${variable} に "devhub://…" で書き、secrets の行は消してください。`,
			);
			continue;
		}
		const ref = isReference(name) ? name : local(name);
		const there = secretEnv[variable];
		if (there !== undefined && there !== ref) {
			staying[variable] = name;
			left.push(
				`${path}.secrets.${variable}（${JSON.stringify(name)}）は移しませんでした: ${path}.secret_env.${variable} にはすでに ${JSON.stringify(there)} があります。使うほうを secret_env に書き、secrets の行は消してください。`,
			);
			continue;
		}
		secretEnv[variable] = ref;
		told.rewritten.push(
			`${path}.secrets.${variable}: ${JSON.stringify(name)} → secret_env.${variable} = ${JSON.stringify(ref)}`,
		);
	}
	if (Object.keys(staying).length > 0) table.secrets = staying;
	else delete table.secrets;
	if (Object.keys(secretEnv).length > 0) table.secret_env = secretEnv;
}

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
