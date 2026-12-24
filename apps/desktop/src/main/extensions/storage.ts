/**
 * What an extension keeps (`ctx.storage`, `workspace.storage`;
 * `docs/extensions.md`, "The API"): main's, on this Mac,
 * `<userData>/extensions/storage/<owner>__<repo>.json`. One file per
 * extension: its DevHub-wide keys and, per Workspace (its folder on its
 * machine, so a container attached or not is the same Workspace), its own.
 *
 * - Values are JSON, at most `MAX_VALUE_BYTES` serialized; a key is a
 *   non-empty string. Setting `undefined` removes the key.
 * - A write replaces the file whole, off main's thread, and "set" means on
 *   disk (`storage/coalescedFile.ts`): sets made at once share a write. A
 *   file that cannot be read or parsed is an error said with its path, never
 *   an empty store: the next write would otherwise destroy what the person
 *   may still repair.
 * - It is the extension's: `forget` does not touch it. A secret is never
 *   kept here (`secrets.ts`).
 */

import {
	machineIdOf,
	isMachineId,
	machinePlace,
} from "../../model/machineId.js";
import type { WorkspaceInfo } from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { join } from "node:path";
import { CoalescedFile } from "../storage/coalescedFile.js";
import {
	JsonShapeRefused,
	readJsonFileAsync,
	refuseNewer,
} from "../storage/jsonFile.js";
import { Refusal } from "../../model/refusal.js";

export const MAX_VALUE_BYTES = 1024 * 1024;
const MAX_KEY_LENGTH = 256;

interface Stored {
	version: 1;
	global: Record<string, JsonValue>;
	workspaces: Record<string, Record<string, JsonValue>>;
}

/**
 * A Workspace as its storage names it: the folder on its machine. The spelling
 * is the file's own (`folderKey` is what DevHub compares places by), known
 * here and to `parseWorkspaceKey` alone.
 */
export function workspaceKey(
	machine: WorkspaceInfo["machine"],
	folder: string,
): string {
	return `${machineIdOf(machine)}\u0000${folder}`;
}

/** `workspaceKey`'s machine and folder again. */
export function parseWorkspaceKey(key: string): {
	readonly machine: WorkspaceInfo["machine"];
	readonly folder: string;
} {
	const cut = key.indexOf("\u0000");
	const machine = cut < 0 ? "" : key.slice(0, cut);
	const folder = key.slice(cut + 1);
	if (!isMachineId(machine) || folder === "") {
		throw new Error(`${JSON.stringify(key)} is not a Workspace's storage key`);
	}
	return { machine: machinePlace(machine), folder };
}

function checkKey(key: unknown): asserts key is string {
	if (typeof key !== "string" || key === "" || key.length > MAX_KEY_LENGTH) {
		throw new Error(
			`a storage key is a non-empty string of at most ${String(MAX_KEY_LENGTH)} characters`,
		);
	}
}

/** A key written (`undefined` `workspace`: the extension's own). */
export type StorageSetListener = (
	repository: string,
	workspace: string | undefined,
	key: string,
) => void;

/** An extension's store, and the file that follows it. */
interface Kept {
	readonly stored: Stored;
	readonly file: CoalescedFile;
}

function decodeStored(value: unknown): Stored {
	refuseNewer(value, 1);
	if ((value as Partial<Stored> | null)?.version !== 1)
		throw new JsonShapeRefused("not version 1");
	return value as Stored;
}

export class ExtensionStorage {
	readonly #root: string;
	readonly #cache = new Map<string, Promise<Kept>>();
	readonly #didSet: StorageSetListener | undefined;

	/** `didSet` hears each key written, once it is on disk. */
	constructor(root: string, didSet?: StorageSetListener) {
		this.#root = root;
		this.#didSet = didSet;
	}

	#path(repository: string): string {
		return join(this.#root, `${repository.replace("/", "__")}.json`);
	}

	#load(repository: string): Promise<Kept> {
		let loaded = this.#cache.get(repository);
		if (loaded === undefined) {
			const path = this.#path(repository);
			loaded = readJsonFileAsync(path, decodeStored, {
				refuse: ({ why, shown, todo, shownTodo }) =>
					new Refusal(
						`${path} cannot be read (${why}): ${todo}`,
						`拡張機能のデータ ${path} を読めません（${shown}）。${shownTodo}`,
					),
			}).then(({ value }) => {
				const stored = value ?? { version: 1, global: {}, workspaces: {} };
				return {
					stored,
					file: new CoalescedFile(
						path,
						() => `${JSON.stringify(stored, null, "\t")}\n`,
					),
				};
			});
			// A failure is not kept: the next ask reads again.
			loaded.catch(() => this.#cache.delete(repository));
			this.#cache.set(repository, loaded);
		}
		return loaded;
	}

	/** `workspace` is a `workspaceKey`; absent for the extension's own. */
	async get(
		repository: string,
		workspace: string | undefined,
		key: unknown,
	): Promise<JsonValue | undefined> {
		checkKey(key);
		const { stored } = await this.#load(repository);
		const scope =
			workspace === undefined ? stored.global : stored.workspaces[workspace];
		return scope !== undefined && Object.hasOwn(scope, key)
			? scope[key]
			: undefined;
	}

	async set(
		repository: string,
		workspace: string | undefined,
		key: unknown,
		value: JsonValue | undefined,
	): Promise<void> {
		checkKey(key);
		if (
			value !== undefined &&
			Buffer.byteLength(JSON.stringify(value)) > MAX_VALUE_BYTES
		) {
			throw new Error(
				`storage keeps at most ${String(MAX_VALUE_BYTES)} bytes a value; ${key} is larger`,
			);
		}
		const { stored, file } = await this.#load(repository);
		const scope =
			workspace === undefined
				? stored.global
				: (stored.workspaces[workspace] ??= {});
		if (value === undefined) delete scope[key];
		else scope[key] = value;
		if (workspace !== undefined && Object.keys(scope).length === 0) {
			delete stored.workspaces[workspace];
		}
		file.changed();
		await file.written();
		this.#didSet?.(repository, workspace, key);
	}

	/** Each Workspace (its `workspaceKey`) that keeps `key`, and its value. */
	async entries(
		repository: string,
		key: unknown,
	): Promise<readonly (readonly [string, JsonValue])[]> {
		checkKey(key);
		const { stored } = await this.#load(repository);
		return Object.entries(stored.workspaces).flatMap(([workspace, scope]) =>
			Object.hasOwn(scope, key) ? [[workspace, scope[key]!] as const] : [],
		);
	}
}
