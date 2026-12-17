/**
 * What main answers the broker (`ext/service`; `docs/editor-extensions.md`,
 * "The API"): the members that are the Mac's, not a part's or the
 * Editor page's. The broker has checked the capability; this checks what
 * the argument says (an `http`/`https` URL, a `devhub:` link, a Workspace
 * that is open, one the caller serves).
 * Each member is one case of `call`; the secrets and storage and the agents'
 * Agents are added to it by their rows.
 */

import type {
	ActiveEditorWire,
	MainServiceParams,
	WorkspaceInfoWire,
} from "../../ipc/extensionBroker.js";
import type { QuickPickRequestWire } from "../../ipc/contract.js";
import type { JsonValue } from "../../ipc/extensionHost.js";
import type { ContainerRef } from "../../model/domain.js";
import type { PublishedTheme } from "../../model/publishedTheme.js";
import { extensionRoles } from "../../model/themes/extensionRoles.js";
import {
	isDevhubLink,
	parseExternalDevhubUrl,
} from "../../model/devhubLink.js";
import type { PickedElement } from "../browser/comments.js";
import type { ExtensionSecrets } from "./secrets.js";
import { workspaceKey, type ExtensionStorage } from "./storage.js";
import { themeOfPublished } from "../editorHost/editorHost.js";
import { MAX_FILE_BYTES } from "../editorHost/files.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";

/** A Workspace's places, as `ExtensionHosts` has them (`WorkspacePlaces`). */
export interface ServicePlaces {
	readonly info: WorkspaceInfoWire;
	/** The Workspace's machine: a file `editor.read` finds in no buffer is read there. */
	readonly machine: ToolchainRuntime;
	readonly toolchain: ToolchainRuntime;
}

export interface ExtensionServicesPorts {
	readonly secrets: ExtensionSecrets;
	readonly storage: Pick<ExtensionStorage, "get" | "set">;
	/** Every open Workspace's facts (the folder the machine's). */
	workspaces(): readonly WorkspaceInfoWire[];
	places(workspace: string): Promise<ServicePlaces>;
	theme(): PublishedTheme | undefined;
	/** The Editor's font: DevHub's monospace family and size. */
	font(): { readonly family: string; readonly size: number };
	/** The extension's name, for a title. */
	nameOf(repository: string): string;
	/** What the extension says, as a notice of its own (`report`). */
	notify(
		repository: string,
		name: string,
		kind: "info" | "warning" | "error",
		text: string,
	): void;
	ask(request: QuickPickRequestWire): Promise<number | string>;
	/** The Agent beside the Workspace's current view, if one is. */
	agentBeside(
		workspace: string,
	): { readonly id: string; readonly name: string } | undefined;
	/** Every Agent of the Workspace, in the Sidebar's order (`agents.list`). */
	agentsOf(
		workspace: string,
	): readonly { readonly id: string; readonly name: string }[];
	/** The Workspace an Agent belongs to; `undefined` for none (or the Orchestrator). */
	workspaceOfAgent(agent: string): string | undefined;
	/** Queue `text` for the Agent as the master's words, sent without a review sheet; refuses when it cannot. */
	sendToAgent(agent: string, text: string): void;
	/**
	 * Hand `path` (the machine's) to the Workspace's Editor, showing its tab
	 * when `reveal`, in a new split or a tab of the tree when `split`.
	 */
	openInEditor(
		workspace: string,
		path: string,
		at: { readonly line: number; readonly column: number } | undefined,
		reveal: boolean,
		split?: "horizontal" | "vertical" | "tab",
	): Promise<void>;
	/**
	 * The extension's page shown in the Workspace, where its every page is
	 * shown (beside its Agent, or in its own view), opened if need be
	 * (`show_page:<owner/repo>`'s path); refuses an extension with no page.
	 */
	showPage(workspace: string, repository: string): Promise<void>;
	/** The Workspace's container attachment (`attachContainer`); refuses what it cannot find or what mounts nothing of the folder. */
	attachContainer(workspace: string, ref: ContainerRef): Promise<void>;
	/**
	 * Follow a `devhub:` link as a chip's click does (`openDevhubUrl`): a link
	 * that leads nowhere is said as that click's notice, not rejected.
	 */
	openDevhubLink(url: string): Promise<void>;
	/**
	 * One element of the Workspace's browser's page in front, picked by the
	 * person for the extension named `title` (`BrowserComments.pickFor`):
	 * `undefined` when they ended picking without one; refuses where there is
	 * nothing to pick in.
	 */
	pickElement(
		workspace: string,
		title: string,
	): Promise<PickedElement | undefined>;
	writeClipboard(text: string): Promise<void>;
	readClipboard(): Promise<string>;
	openExternal(url: string): Promise<void>;
	/** The Workspaces' settings: read, and written to the layer DevHub writes (`WRITTEN_LAYER`). */
	readonly settings: {
		get(workspace: string, section: string | undefined): Promise<JsonValue>;
		set(
			workspace: string,
			key: string,
			value: JsonValue | undefined,
		): Promise<unknown>;
	};
	/** A window of the Workspace's terminal running `argv` on its machine or in its toolchain. */
	runTerminal(
		workspace: string,
		argv: readonly string[],
		options: { readonly title?: string; readonly in: "machine" | "toolchain" },
	): Promise<void>;
	/**
	 * A `pane` command (`devhub --tell pane …`'s words) for the Workspace on
	 * screen, as the person: what it said, and its data.
	 */
	runPane(
		words: readonly string[],
	): Promise<{ readonly message: string; readonly data: unknown }>;
}

/** The longest link `links.open` follows: a file's path, percent-encoded, with room. */
export const MAX_LINK_LENGTH = 8192;

function text(value: JsonValue | undefined, what: string): string {
	if (typeof value !== "string") throw new Error(`${what} must be text`);
	return value;
}

function items(value: JsonValue | undefined, what: string): JsonValue[] {
	if (!Array.isArray(value)) throw new Error(`${what} must be a list`);
	return value;
}

function record(
	value: JsonValue | undefined,
	what: string,
): Record<string, JsonValue> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`${what} must be an object`);
	}
	return value as Record<string, JsonValue>;
}

/** A `ContainerRef` from its wire form, each way with the fields it needs. */
function containerRef(ref: Record<string, JsonValue>): ContainerRef {
	switch (ref["by"]) {
		case "name":
			return { by: "name", name: text(ref["name"], "the container's name") };
		case "compose":
			return {
				by: "compose",
				project: text(ref["project"], "the Compose project"),
				service: text(ref["service"], "the Compose service"),
			};
		case "devcontainer":
			return {
				by: "devcontainer",
				configFile: text(ref["configFile"], "the configuration file"),
			};
		default:
			throw new Error("a container is named by name, compose or devcontainer");
	}
}

export class ExtensionServices {
	readonly #ports: ExtensionServicesPorts;

	constructor(ports: ExtensionServicesPorts) {
		this.#ports = ports;
	}

	async call(params: MainServiceParams): Promise<JsonValue> {
		const { args } = params;
		const ports = this.#ports;
		const title = ports.nameOf(params.repository);
		switch (params.member) {
			case "workspaces.list": {
				const out: JsonValue[] = [];
				for (const info of ports.workspaces()) {
					const there = await this.#inPlace(params, info);
					if (there !== undefined) out.push(there);
				}
				return out;
			}
			case "workspaces.get": {
				const id = text(args[0], "the Workspace's id");
				const found = ports.workspaces().find((one) => one.id === id);
				if (found === undefined)
					throw new Error(`${id} is not an open Workspace`);
				const there = await this.#inPlace(params, found);
				if (there === undefined) {
					throw new Error(
						`${found.folder} is not mounted in the toolchain, so ${id} has no folder there`,
					);
				}
				return there;
			}
			case "ui.notify": {
				const kind = text(args[0], "the kind");
				if (kind !== "info" && kind !== "warning" && kind !== "error") {
					throw new Error(`${kind} is not a kind of notification`);
				}
				ports.notify(params.repository, title, kind, text(args[1], "the text"));
				return null;
			}
			case "ui.ask": {
				const answers = items(args[1], "the answers").map((one) =>
					record(one, "an answer"),
				);
				const chosen = await ports.ask({
					title,
					question: text(args[0], "the question"),
					rows: answers.map((one) => ({
						label: text(one["label"], "a label"),
					})),
				});
				return typeof chosen === "number" &&
					chosen >= 0 &&
					chosen < answers.length
					? (answers[chosen]?.["id"] ?? null)
					: null;
			}
			case "ui.input": {
				const chosen = await ports.ask({
					title,
					question: text(args[0], "the prompt"),
					rows: [],
					input: { default: typeof args[1] === "string" ? args[1] : "" },
				});
				return typeof chosen === "string" ? chosen : null;
			}
			case "ui.pick": {
				const rows = items(args[0], "the items").map((one) =>
					record(one, "an item"),
				);
				const chosen = await ports.ask({
					title,
					question: "",
					rows: rows.map((one) => ({
						label: text(one["label"], "a label"),
						...(typeof one["description"] === "string"
							? { detail: one["description"] }
							: {}),
					})),
				});
				return typeof chosen === "number" && chosen >= 0 && chosen < rows.length
					? (rows[chosen]?.["value"] ?? null)
					: null;
			}
			case "ui.theme": {
				const published = ports.theme();
				if (published === undefined) throw new Error("DevHub has no theme yet");
				const font = ports.font();
				return {
					kind: published.kind,
					roles: extensionRoles(themeOfPublished(published)),
					font: { family: font.family, size: font.size },
				};
			}
			case "ui.active":
				return this.#active(
					params,
					record(args[0], "the active editor") as unknown as ActiveEditorWire,
				);
			case "clipboard.write":
				await ports.writeClipboard(text(args[0], "the text"));
				return null;
			case "layout.pane": {
				const answer = await ports.runPane(
					items(args[0], "the words").map((one) => text(one, "a word")),
				);
				return {
					message: answer.message,
					// What `--json` prints: JSON already.
					data: (answer.data ?? null) as JsonValue,
				};
			}
			case "clipboard.read":
				return ports.readClipboard();
			case "browser.open": {
				const url = text(args[0], "the URL");
				let parsed: URL;
				try {
					parsed = new URL(url);
				} catch {
					throw new Error(`${url} is not a URL`);
				}
				if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
					throw new Error(
						`browser.open takes http and https URLs, not ${parsed.protocol}`,
					);
				}
				await ports.openExternal(parsed.href);
				return null;
			}
			case "browser.pickElement": {
				const id = this.#reachable(params, args[0], "its browser");
				const picked = await ports.pickElement(id, title);
				return picked === undefined ? null : (picked as unknown as JsonValue);
			}
			case "workspace.terminal.run": {
				const id = text(args[0], "the Workspace's id");
				const argv = items(args[1], "the argv").map((one) =>
					text(one, "an argument"),
				);
				if (argv.length === 0)
					throw new Error("terminal.run needs a program to run");
				const options =
					args[2] === undefined || args[2] === null
						? {}
						: record(args[2], "the options");
				const where = options["in"] ?? "machine";
				if (where !== "machine" && where !== "toolchain") {
					throw new Error(
						`${String(where)} is not a place to run in (machine or toolchain)`,
					);
				}
				await ports.runTerminal(id, argv, {
					in: where,
					...(typeof options["title"] === "string"
						? { title: options["title"] }
						: {}),
				});
				return null;
			}
			case "workspace.attachContainer": {
				const id = text(args[0], "the Workspace's id");
				const ref = record(args[1], "the container's ref");
				if (args[2] !== undefined && args[2] !== null) {
					throw new Error(
						"attachContainer's folder is not supported yet: it attaches the Workspace's own folder",
					);
				}
				await ports.attachContainer(id, containerRef(ref));
				return null;
			}
			case "agents.beside": {
				const id = this.#reachable(params, args[0], "its Agents");
				return ports.agentBeside(id) ?? null;
			}
			case "agents.list": {
				const id = this.#reachable(params, args[0], "its Agents");
				return ports.agentsOf(id).map((one) => ({ ...one }));
			}
			case "agents.send": {
				const agent = text(args[0], "the Agent's id");
				const home = ports.workspaceOfAgent(agent);
				if (home === undefined || !params.reach.includes(home)) {
					throw new Error(
						`${agent} is not an Agent of a Workspace this part serves`,
					);
				}
				ports.sendToAgent(agent, text(args[1], "the text"));
				return null;
			}
			case "links.open": {
				const url = text(args[0], "the link").trim();
				if (url.length > MAX_LINK_LENGTH)
					throw new Error(
						`links.open takes a link of at most ${MAX_LINK_LENGTH} characters, not ${url.length}`,
					);
				if (!isDevhubLink(url))
					throw new Error(
						`links.open takes devhub: links, not ${JSON.stringify(url.slice(0, 80))}`,
					);
				const parsed = parseExternalDevhubUrl(url);
				if (!parsed.ok)
					throw new Error(
						`${url} は devhub: リンクとして読めません: ${parsed.problem}`,
					);
				await ports.openDevhubLink(url);
				return null;
			}
			case "workspace.editor.open": {
				const id = text(args[0], "the Workspace's id");
				const options =
					args[2] === undefined || args[2] === null
						? {}
						: record(args[2], "the options");
				const split = options["split"];
				if (
					split !== undefined &&
					split !== null &&
					split !== "horizontal" &&
					split !== "vertical" &&
					split !== "tab"
				) {
					throw new Error(
						"editor.open's split must be horizontal, vertical or tab",
					);
				}
				const info = (await ports.places(id)).info;
				const file = await this.#machinePath(
					params,
					info,
					text(args[1], "the file"),
				);
				const at =
					options["at"] === undefined || options["at"] === null
						? undefined
						: record(options["at"], "at");
				await ports.openInEditor(
					id,
					file,
					at === undefined
						? undefined
						: {
								line: Number(at["lineNumber"]),
								column: Number(at["column"]),
							},
					options["reveal"] === true,
					...(split === undefined || split === null
						? []
						: [split as "horizontal" | "vertical" | "tab"]),
				);
				return null;
			}
			case "pages.show":
				await ports.showPage(
					text(args[0], "the Workspace's id"),
					params.repository,
				);
				return null;
			case "workspace.editor.read": {
				// No buffer of it on the Editor page (the broker asked first): the disk's.
				const id = text(args[0], "the Workspace's id");
				const places = await ports.places(id);
				const file = await this.#machinePath(
					params,
					places.info,
					text(args[1], "the file"),
				);
				// `editor.read` is the Workspace's: its folder's files.
				const folder = places.info.folder.replace(/\/+$/u, "");
				if (!file.startsWith(`${folder}/`)) {
					throw new Error(
						`${file} is not in the Workspace's folder ${folder}, so editor.read cannot read it`,
					);
				}
				return {
					text: await places.machine.readTextFile(file, MAX_FILE_BYTES),
				};
			}
			case "secrets.get":
				return (await ports.secrets.get(args[0])) ?? null;
			case "secrets.set":
				await ports.secrets.set(args[0], args[1]);
				return null;
			case "storage.get":
				return (
					(await ports.storage.get(params.repository, undefined, args[0])) ??
					null
				);
			case "storage.set":
				await ports.storage.set(
					params.repository,
					undefined,
					args[0],
					args[1] ?? undefined,
				);
				return null;
			case "workspace.settings.get": {
				const id = text(args[0], "the Workspace's id");
				const section =
					args[1] === undefined || args[1] === null
						? undefined
						: text(args[1], "the section");
				return await ports.settings.get(id, section);
			}
			case "workspace.settings.set": {
				const id = text(args[0], "the Workspace's id");
				const key = text(args[1], "the setting's name");
				// Left out: removed. `null` goes on, to be refused (TOML has none).
				await ports.settings.set(
					id,
					key,
					args.length > 2 ? args[2] : undefined,
				);
				return null;
			}
			case "workspace.storage.get":
				return (
					(await ports.storage.get(
						params.repository,
						this.#folderKey(args[0]),
						args[1],
					)) ?? null
				);
			case "workspace.storage.set":
				await ports.storage.set(
					params.repository,
					this.#folderKey(args[0]),
					args[1],
					args[2] ?? undefined,
				);
				return null;
			default:
				throw new Error(`${params.member} is not answered by main yet`);
		}
	}

	/** A Workspace id the caller may reach with `what`. */
	#reachable(
		params: MainServiceParams,
		id: JsonValue | undefined,
		what: string,
	): string {
		const workspace = text(id, "the Workspace's id");
		if (!params.reach.includes(workspace)) {
			throw new Error(
				`${workspace} is not a Workspace this part serves, so it cannot reach ${what}`,
			);
		}
		return workspace;
	}

	/**
	 * A toolchain part's `paths` as the machine names them (`to: "machine"`),
	 * or the machine's as the toolchain does (`to: "place"`); `null` for one
	 * not under a mount (`ext/paths`).
	 */
	async paths(
		workspace: string,
		paths: readonly string[],
		to: "machine" | "place",
	): Promise<(string | null)[]> {
		const { toolchain } = await this.#ports.places(workspace);
		return paths.map(
			(path) =>
				(to === "machine"
					? toolchain.paths.toMachine(path)
					: toolchain.paths.toToolchain(path)) ?? null,
		);
	}

	/** `path` as the machine names it, from the caller's place. */
	async #machinePath(
		params: MainServiceParams,
		info: WorkspaceInfoWire,
		path: string,
	): Promise<string> {
		if (params.role !== "toolchain") return path;
		const { toolchain } = await this.#ports.places(info.id);
		const mapped = toolchain.paths.toMachine(path);
		if (mapped === undefined) {
			throw new Error(
				`${path} is not under a mount of the toolchain, so the Editor cannot name it`,
			);
		}
		return mapped;
	}

	/** The storage key of the Workspace `id`: its folder on its machine. */
	#folderKey(id: unknown): string {
		const found = this.#ports.workspaces().find((one) => one.id === id);
		if (found === undefined)
			throw new Error(`${String(id)} is not an open Workspace`);
		return workspaceKey(found.machine, found.folder);
	}

	/** A Workspace's facts with its folder named in the caller's place; none when unmounted there. */
	async #inPlace(
		params: MainServiceParams,
		info: WorkspaceInfoWire,
	): Promise<JsonValue | undefined> {
		const folder = await this.#named(params.role, info, info.folder);
		return folder === undefined ? undefined : { ...info, folder };
	}

	/** `path` (the machine's) as `role`'s place names it; `undefined` when not there. */
	async #named(
		role: MainServiceParams["role"],
		info: WorkspaceInfoWire,
		path: string,
	): Promise<string | undefined> {
		if (role !== "toolchain") return path;
		const { toolchain } = await this.#ports.places(info.id);
		return toolchain.paths.toToolchain(path);
	}

	async #active(
		params: MainServiceParams,
		active: ActiveEditorWire,
	): Promise<JsonValue> {
		const workspace = params.workspace;
		if (workspace === null) return null;
		const { info } = await this.#ports.places(workspace);
		const file = await this.#named(params.role, info, active.file);
		if (file === undefined) return null;
		return {
			workspace: {
				...info,
				folder:
					(await this.#named(params.role, info, info.folder)) ?? info.folder,
			},
			file,
			languageId: active.languageId,
			version: active.version,
			selections: active.selections,
			mode: active.mode,
			settings: active.settings,
		} as unknown as JsonValue;
	}
}
