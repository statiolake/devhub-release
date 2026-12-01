/**
 * What an extension keeps (`ctx.storage`, `workspace.storage`;
 * `docs/editor-extensions.md`, "The API"; XT11): main's, on this Mac,
 * `<userData>/extensions/storage/<owner>__<repo>.json`. One file per
 * extension: its DevHub-wide keys and, per Workspace (its folder on its
 * machine, so a container attached or not is the same Workspace), its own.
 *
 * - Values are JSON, at most `MAX_VALUE_BYTES` serialized; a key is a
 *   non-empty string. Setting `undefined` removes the key.
 * - A write is atomic (staged beside, renamed) and writes of one file run
 *   one after another. A file that cannot be read or parsed is an error
 *   said with its path, never an empty store: the next write would
 *   otherwise destroy what the person may still repair.
 * - It is the extension's: `forget` does not touch it. A secret is never
 *   kept here (`secrets.ts`).
 */

import { promises as fs } from "node:fs";
import { join } from "node:path";
import type { JsonValue } from "../../ipc/extensionHost.js";

export const MAX_VALUE_BYTES = 1024 * 1024;
const MAX_KEY_LENGTH = 256;

interface Stored {
	version: 1;
	global: Record<string, JsonValue>;
	workspaces: Record<string, Record<string, JsonValue>>;
}

/** A Workspace as its storage names it: the folder on its machine. */
export function workspaceKey(
	machine:
		| { readonly kind: "local" }
		| { readonly kind: "ssh"; readonly host: string },
	folder: string,
): string {
	return `${machine.kind === "local" ? "local" : `ssh:${machine.host}`}\u0000${folder}`;
}

function checkKey(key: unknown): asserts key is string {
	if (typeof key !== "string" || key === "" || key.length > MAX_KEY_LENGTH) {
		throw new Error(
			`a storage key is a non-empty string of at most ${String(MAX_KEY_LENGTH)} characters`,
		);
	}
}

export class ExtensionStorage {
	readonly #root: string;
	readonly #cache = new Map<string, Promise<Stored>>();
	readonly #writing = new Map<string, Promise<void>>();

	constructor(root: string) {
		this.#root = root;
	}

	#path(repository: string): string {
		return join(this.#root, `${repository.replace("/", "__")}.json`);
	}

	#load(repository: string): Promise<Stored> {
		let loaded = this.#cache.get(repository);
		if (loaded === undefined) {
			const path = this.#path(repository);
			loaded = fs.readFile(path, "utf8").then(
				(text) => {
					try {
						const parsed = JSON.parse(text) as Stored;
						if (parsed.version !== 1) throw new Error("not version 1");
						return parsed;
					} catch (failure: unknown) {
						throw new Error(
							`${path} cannot be read (${failure instanceof Error ? failure.message : String(failure)}): repair or remove it`,
						);
					}
				},
				(failure: NodeJS.ErrnoException) => {
					if (failure.code === "ENOENT") {
						return { version: 1, global: {}, workspaces: {} } satisfies Stored;
					}
					throw new Error(`${path} cannot be read: ${failure.message}`);
				},
			);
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
		const stored = await this.#load(repository);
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
		const stored = await this.#load(repository);
		const scope =
			workspace === undefined
				? stored.global
				: (stored.workspaces[workspace] ??= {});
		if (value === undefined) delete scope[key];
		else scope[key] = value;
		if (workspace !== undefined && Object.keys(scope).length === 0) {
			delete stored.workspaces[workspace];
		}
		const previous = this.#writing.get(repository) ?? Promise.resolve();
		const next = previous
			.catch(() => undefined)
			.then(() => this.#write(repository, stored));
		this.#writing.set(repository, next);
		await next;
	}

	async #write(repository: string, stored: Stored): Promise<void> {
		const path = this.#path(repository);
		await fs.mkdir(this.#root, { recursive: true });
		const staged = `${path}.${String(process.pid)}.new`;
		await fs.writeFile(staged, `${JSON.stringify(stored, null, "\t")}\n`);
		await fs.rename(staged, path);
	}
}
