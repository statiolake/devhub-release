/**
 * The settings tree's files, read and written (decisions 23 and 24;
 * `model/workspaceSettings.ts` merges them): the person's
 * `editor-settings.toml` beside DevHub's `settings.toml`, on this Mac,
 * under a Workspace's `.vscode/settings.json` under its
 * `.devhub/settings.toml`, both in the Workspace's folder on its machine.
 *
 * - **Read** when a Workspace's host starts (`host/configuration`), when an
 *   extension asks (`workspace.settings.get`), and after each write.
 * - **Written** only through the extension API (`workspace.settings.set`),
 *   and only to `.devhub/settings.toml`, edited in place (`tomlDocument.ts`:
 *   comments and order kept); `.vscode/settings.json` and
 *   `editor-settings.toml` are never written.
 * - **A change** is told to every listener: the Workspace's hosts (their
 *   servers' `workspace/didChangeConfiguration`) and the broker
 *   (`workspace.settings.onDidChange`). A write DevHub makes is told at
 *   once; `editor-settings.toml` is watched as `settings.toml` is
 *   (`watchSettingsFile` calls `checkUser`) and an edit of it re-reads every
 *   Workspace already told; an edit of a Workspace's files by hand is read at the next read:
 *   the hosts' next start (`:lsp restart` does not re-read), or an
 *   extension's next `get`, which tells the listeners when what it read
 *   differs from what they were told.
 * - **What could not be read** (a file that is not JSON or TOML, a
 *   language override, a file DevHub could not open) is said in main's log
 *   and in the Workspace's hosts' logs (`problems`), and that file counts as
 *   empty: the Workspace's servers still start.
 */

import { posix } from "node:path";
import {
	DEVHUB_SETTINGS,
	settingsSection,
	USER_SETTINGS,
	VSCODE_SETTINGS,
	workspaceSettings,
	type SettingsTree,
	type SettingValue,
} from "../../model/workspaceSettings.js";
import {
	parseTomlValue,
	updateTomlDocument,
	type TomlValue,
} from "../../model/tomlDocument.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";

/** No file of the tree is bigger than this. */
const MAX_SETTINGS_BYTES = 1024 * 1024;

/** Where a Workspace's settings are: its machine and its folder there. */
export interface SettingsPlace {
	readonly folder: string;
	readonly machine: Pick<
		ToolchainRuntime,
		"where" | "stat" | "readTextFile" | "writeTextFile" | "exec"
	>;
}

export interface WorkspaceSettingsPorts {
	place(workspace: string): Promise<SettingsPlace>;
	/**
	 * `editor-settings.toml`'s text on this Mac (`undefined`: it is not
	 * there; a failure to read it throws). Absent: no user layer.
	 */
	user?(): Promise<string | undefined>;
	log(line: string): void;
}

/** The tree as read, and what of it could not be read. */
export interface SettingsRead {
	readonly settings: SettingsTree;
	readonly problems: readonly string[];
}

export type SettingsListener = (
	workspace: string,
	settings: SettingsTree,
) => void;

function isTree(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `raw` (a TOML document's value) with the setting `key` (dotted) set to
 * `value`, or removed when `undefined`: where the document already spells
 * it (a quoted dotted key at the top level, the only level one is a path,
 * or a table), there; else as tables.
 */
export function withSetting(
	raw: Readonly<Record<string, unknown>>,
	key: string,
	value: TomlValue | undefined,
): Record<string, TomlValue> {
	const segments = key.split(".");
	if (segments.some((one) => one === ""))
		throw new Error(`${key} is not a setting's name`);
	const place = (
		table: Readonly<Record<string, unknown>>,
		rest: readonly string[],
		top: boolean,
	): Record<string, unknown> => {
		const out: Record<string, unknown> = { ...table };
		for (let take = top ? rest.length : 1; take >= 1; take--) {
			const literal = rest.slice(0, take).join(".");
			if (!(literal in out)) continue;
			if (take === rest.length) {
				if (value === undefined) delete out[literal];
				else out[literal] = value;
				return out;
			}
			const inner = out[literal];
			if (isTree(inner)) {
				const placed = place(inner, rest.slice(take), false);
				if (Object.keys(placed).length === 0) delete out[literal];
				else out[literal] = placed;
				return out;
			}
		}
		if (value === undefined) return out;
		const [first = "", ...deeper] = rest;
		out[first] = deeper.length === 0 ? value : place({}, deeper, false);
		return out;
	};
	return place(raw, segments, true) as Record<string, TomlValue>;
}

function tomlValue(value: SettingValue, key: string): TomlValue {
	if (value === null)
		throw new Error(
			`${key} cannot be set to null: TOML has none (set it to undefined to remove it)`,
		);
	if (Array.isArray(value))
		return value.map((one: SettingValue) => tomlValue(one, key));
	if (typeof value === "object") {
		const out: Record<string, TomlValue> = {};
		for (const [name, one] of Object.entries(value))
			out[name] = tomlValue(one, `${key}.${name}`);
		return out;
	}
	return value as TomlValue;
}

export class WorkspaceSettings {
	readonly #ports: WorkspaceSettingsPorts;
	readonly #told = new Map<string, string>();
	readonly #listeners = new Set<SettingsListener>();
	/** One write at a time per Workspace. */
	readonly #writing = new Map<string, Promise<unknown>>();
	/** `editor-settings.toml`'s text as last read; `null`: not read yet. */
	#userText: string | undefined | null = null;

	constructor(ports: WorkspaceSettingsPorts) {
		this.#ports = ports;
	}

	onDidChange(listener: SettingsListener): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	async #text(
		place: SettingsPlace,
		relative: string,
		problems: string[],
	): Promise<string | undefined> {
		const path = posix.join(place.folder, relative);
		try {
			if ((await place.machine.stat(path)) !== "file") return undefined;
			return await place.machine.readTextFile(path, MAX_SETTINGS_BYTES);
		} catch (failure: unknown) {
			problems.push(
				`${relative} could not be read${place.machine.where}: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
			return undefined;
		}
	}

	/** `editor-settings.toml` read now, parsed; what is wrong with it in `problems`. */
	async #user(
		problems: string[],
	): Promise<Record<string, unknown> | undefined> {
		if (this.#ports.user === undefined) return undefined;
		let text: string | undefined;
		try {
			text = await this.#ports.user();
		} catch (failure: unknown) {
			problems.push(
				`${USER_SETTINGS} could not be read: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
			return undefined;
		}
		this.#userText = text;
		if (text === undefined) return undefined;
		try {
			return parseTomlValue(text);
		} catch (failure: unknown) {
			problems.push(
				`${USER_SETTINGS} is not read: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
			return undefined;
		}
	}

	/**
	 * The Workspace's settings now, as one tree, with what could not be
	 * read; a change since last told is told.
	 */
	async state(workspace: string): Promise<SettingsRead> {
		const place = await this.#ports.place(workspace);
		const problems: string[] = [];
		const user = await this.#user(problems);
		const vscode = await this.#text(place, VSCODE_SETTINGS, problems);
		const devhubText = await this.#text(place, DEVHUB_SETTINGS, problems);
		let devhub: Record<string, unknown> | undefined;
		if (devhubText !== undefined) {
			try {
				devhub = parseTomlValue(devhubText);
			} catch (failure: unknown) {
				problems.push(
					`${DEVHUB_SETTINGS} is not read: ${failure instanceof Error ? failure.message : String(failure)}`,
				);
			}
		}
		const settings = workspaceSettings({ user, vscode, devhub }, problems);
		for (const problem of problems)
			this.#ports.log(
				`the settings of ${workspace} (${place.folder}): ${problem}`,
			);
		const json = JSON.stringify(settings);
		const told = this.#told.get(workspace);
		this.#told.set(workspace, json);
		if (told !== undefined && told !== json)
			for (const listener of this.#listeners) listener(workspace, settings);
		return { settings, problems };
	}

	/** The Workspace's settings now, as one tree; a change since last told is told. */
	async read(workspace: string): Promise<SettingsTree> {
		return (await this.state(workspace)).settings;
	}

	/**
	 * Read `editor-settings.toml` again; changed, every Workspace already
	 * told is read again, so its listeners are told what it is now.
	 */
	async checkUser(): Promise<void> {
		if (this.#ports.user === undefined) return;
		const was = this.#userText;
		let now: string | undefined;
		try {
			now = await this.#ports.user();
		} catch (failure: unknown) {
			// Said when a read uses it; a watch event repeats nothing.
			now = `\u0000unreadable: ${failure instanceof Error ? failure.message : String(failure)}`;
		}
		if (now === was) return;
		this.#userText = now;
		if (was === null) return;
		for (const workspace of [...this.#told.keys()]) {
			try {
				await this.state(workspace);
			} catch (failure: unknown) {
				// Not read again until a read finds it (it may be closed).
				this.#told.delete(workspace);
				this.#ports.log(
					`the settings of ${workspace} were not read again after ${USER_SETTINGS} changed: ${failure instanceof Error ? failure.message : String(failure)}`,
				);
			}
		}
	}

	/** A section of `read`, or all of it. */
	async get(
		workspace: string,
		section: string | undefined,
	): Promise<SettingValue> {
		return settingsSection(await this.read(workspace), section);
	}

	/**
	 * Set `key` (dotted) in `.devhub/settings.toml` to `value`, or remove it
	 * when `undefined`; the merged settings after, told to the listeners.
	 */
	set(
		workspace: string,
		key: string,
		value: SettingValue | undefined,
	): Promise<SettingsTree> {
		const before = this.#writing.get(workspace) ?? Promise.resolve();
		const done = before
			.catch(() => undefined)
			.then(() => this.#set(workspace, key, value));
		this.#writing.set(workspace, done);
		return done;
	}

	async #set(
		workspace: string,
		key: string,
		value: SettingValue | undefined,
	): Promise<SettingsTree> {
		// What the listeners have, so the write's change is told to them.
		if (!this.#told.has(workspace)) await this.read(workspace);
		const place = await this.#ports.place(workspace);
		const path = posix.join(place.folder, DEVHUB_SETTINGS);
		const kind = await place.machine.stat(path);
		const source =
			kind === "file"
				? await place.machine.readTextFile(path, MAX_SETTINGS_BYTES)
				: "";
		let raw: Record<string, unknown>;
		try {
			raw = parseTomlValue(source);
		} catch (failure: unknown) {
			throw new Error(
				`${DEVHUB_SETTINGS} is not TOML, so ${key} was not written: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
		}
		const desired = withSetting(
			raw,
			key,
			value === undefined ? undefined : tomlValue(value, key),
		);
		const text = updateTomlDocument(source, desired);
		if (kind === "absent") {
			const made = await place.machine.exec({
				argv: ["/bin/sh", "-c", 'mkdir -p -- "$1"', "sh", posix.dirname(path)],
				deadline: OperationDeadline.in(30_000),
				cancel: new CancellationToken(),
				limits: {
					stdoutBytes: 4096,
					stderrBytes: 4096,
					overflow: { kind: "truncate" },
				},
			});
			if (made.code !== 0)
				throw new Error(
					`${posix.dirname(path)} could not be made${place.machine.where}: ${made.stderr.toString("utf8").trim() || `exit ${String(made.code)}`}`,
				);
		}
		await place.machine.writeTextFile(path, text, 0o644);
		// `read` tells the listeners, since it differs from what was read first.
		return this.read(workspace);
	}
}
