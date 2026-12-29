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
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { throwRejected } from "../../model/failure.js";
import { isMissing } from "../../model/isMissing.js";
import { isRecord } from "../../model/record.js";
import { CoalescedFile } from "../storage/coalescedFile.js";
import {
	JsonShapeRefused,
	readJsonFileAsync,
	refuseNewer,
} from "../storage/jsonFile.js";
import { Refusal } from "../../model/refusal.js";
import { keptUnlessFailed } from "../../model/keptUnlessFailed.js";
import { inTurn, turnsOver, type Turns } from "../../model/inTurn.js";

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
export function parseWorkspaceKey(
	key: string,
): Pick<WorkspaceInfo, "machine" | "folder"> {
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
	if (!isRecord(value) || value.version !== 1)
		throw new JsonShapeRefused("not version 1");
	const { global, workspaces } = value;
	if (
		!isRecord(global) ||
		!isRecord(workspaces) ||
		!Object.values(workspaces).every(isRecord)
	)
		throw new JsonShapeRefused("its keys are not by Workspace");
	return value as unknown as Stored;
}

export class ExtensionStorage {
	readonly #root: string;
	readonly #cache = new Map<string, Promise<Kept>>();
	readonly #didSet: StorageSetListener | undefined;
	/** The Workspaces' data on its way, one after another (`move`). */
	readonly #moves: Turns<this> = new Map();

	/** `didSet` hears each key written, once it is on disk. */
	constructor(root: string, didSet?: StorageSetListener) {
		this.#root = root;
		this.#didSet = didSet;
	}

	#path(repository: string): string {
		return join(this.#root, `${repository.replace("/", "__")}.json`);
	}

	#load(repository: string): Promise<Kept> {
		return keptUnlessFailed(this.#cache, repository, async () => {
			const path = this.#path(repository);
			const { value } = await readJsonFileAsync(path, decodeStored, {
				refuse: ({ why, shown, todo, shownTodo }) =>
					new Refusal(
						`${path} cannot be read (${why}): ${todo}`,
						`拡張機能のデータ ${path} を読めません（${shown}）。${shownTodo}`,
					),
			});
			const stored = value ?? { version: 1, global: {}, workspaces: {} };
			return {
				stored,
				file: new CoalescedFile(
					path,
					() => `${JSON.stringify(stored, null, "\t")}\n`,
				),
			};
		});
	}

	/** `workspace` is a `workspaceKey`; absent for the extension's own. */
	async get(
		repository: string,
		workspace: string | undefined,
		key: unknown,
	): Promise<JsonValue | undefined> {
		checkKey(key);
		await turnsOver(this.#moves, this);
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
		await turnsOver(this.#moves, this);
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

	/**
	 * A Workspace's folder went from `from` to `to` (`workspaceKey`s; the person
	 * said where): what every extension keeps of it goes along, one that is
	 * off now too. Where the new place kept a key already, that value stays
	 * under the old one: neither is lost. What is asked for meanwhile waits,
	 * so an extension never finds the new place empty. Throws once every file
	 * was tried: one that cannot be read costs only its own extension's.
	 */
	move(from: string, to: string): Promise<void> {
		return inTurn(this.#moves, this, () => this.#move(from, to));
	}

	async #move(from: string, to: string): Promise<void> {
		if (from === to) return;
		const names = await readdir(this.#root).catch((failure: unknown) => {
			if (isMissing(failure)) return [];
			throw failure;
		});
		const tried = await Promise.allSettled(
			names.map(async (name) => {
				// An owner's name holds no `_`, so the first two are `#path`'s.
				const repository = /^([^_]+)__(.+)\.json$/u.exec(name);
				if (repository === null) return;
				const { stored, file } = await this.#load(
					`${repository[1]!}/${repository[2]!}`,
				);
				const goes = stored.workspaces[from];
				if (goes === undefined) return;
				const had = stored.workspaces[to] ?? {};
				const stays = Object.entries(had).filter(([key]) =>
					Object.hasOwn(goes, key),
				);
				stored.workspaces[to] = { ...had, ...goes };
				if (stays.length === 0) delete stored.workspaces[from];
				else stored.workspaces[from] = Object.fromEntries(stays);
				file.changed();
				await file.written();
			}),
		);
		throwRejected(tried);
	}

	/** Each Workspace (its `workspaceKey`) that keeps `key`, and its value. */
	async entries(
		repository: string,
		key: unknown,
	): Promise<readonly (readonly [string, JsonValue])[]> {
		checkKey(key);
		await turnsOver(this.#moves, this);
		const { stored } = await this.#load(repository);
		return Object.entries(stored.workspaces).flatMap(([workspace, scope]) =>
			Object.hasOwn(scope, key) ? [[workspace, scope[key]!] as const] : [],
		);
	}
}
