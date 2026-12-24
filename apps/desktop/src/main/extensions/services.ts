/**
 * What main answers the broker (`ext/service`; `docs/extensions.md`,
 * "The API"): the members that are the Mac's, not a part's or the
 * Editor page's. The broker has checked the capability; this checks, before
 * any member runs, that the Workspace or the Agent it names is one the caller
 * may name (`#refuseBeyond`), and then what else the argument says (an
 * `http`/`https` URL, a `devhub:` link, a Workspace that is open).
 * Each member is one case of `call`; the secrets and storage and the agents'
 * Agents are added to it by their rows.
 */

import { isWebAddress } from "../../model/outsideLinks.js";
import type { OpenSplit } from "../../ipc/editor.js";
import type {
	PartRole,
	PickedElement,
	WorkspaceInfo,
} from "../../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type {
	BrokerExtension,
	MainServiceParams,
	PartFile,
	TerminalRunArgs,
} from "../../ipc/extensionBroker.js";
import {
	type GivenAnswer,
	type Questions,
	typedAnswer,
	wordOf,
} from "../questions/questions.js";
import type { ExtensionCommands } from "../shell/extensionCommands.js";
import type { ContainerRef } from "../../../../../packages/extension-api/devhub.js";
import {
	type PublishedTheme,
	themeOfPublished,
} from "../../model/publishedTheme.js";
import { extensionRoles } from "../../model/themes/extensionRoles.js";
import {
	notALink,
	isDevhubLink,
	parseExternalDevhubUrl,
} from "../../model/devhubLink.js";
import { argumentReaders } from "../../model/extensions/arguments.js";
import type { ExtensionSecrets } from "./secrets.js";
import { workspaceKey, type ExtensionStorage } from "./storage.js";
import {
	DETECT,
	EditorFiles,
	MAX_FILE_BYTES,
	type FilesRuntime,
} from "../editorHost/files.js";
import { partFiles } from "./partFiles.js";
import { readPaneLine } from "./paneLine.js";
import {
	capabilityRefusal,
	isOwnWorkspace,
	partPlaceLabel,
	refused,
	workspaceRefusal,
} from "../../ipc/extensionAccess.js";
import { memberNamed } from "../../model/extensions/apiMembers.js";
import type { PartPlace } from "../../model/extensions/capabilities.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";

/** A Workspace's places, as `ExtensionHosts` has them (`WorkspacePlaces`). */
export interface ServicePlaces {
	readonly info: WorkspaceInfo;
	/** The Workspace's machine: a file `editor.read` finds in no buffer is read there. */
	readonly machine: ToolchainRuntime;
	readonly toolchain: ToolchainRuntime;
}

/** The text of `file` as the Editor would open it, or a refusal that names it as the caller did. */
async function textOnDisk(
	machine: FilesRuntime,
	file: string,
	named: string,
): Promise<string> {
	const files = new EditorFiles(() => Promise.resolve(machine), {
		local: true,
		pollMs: 0,
		onChange: () => undefined,
	});
	const read = await files.read(file, DETECT, true);
	switch (read.kind) {
		case "text":
			return read.text;
		case "absent":
			throw new Error(`${named} is not there, so editor.read cannot read it`);
		case "refused":
			throw new Error(`editor.read did not read ${named}: ${read.reason}`);
		case "large":
			throw new Error(
				`editor.read did not read ${named}: it is ${String(read.bytes)} bytes, past the ${String(MAX_FILE_BYTES / 1024 / 1024)} MiB it reads`,
			);
	}
}

export interface ExtensionServicesPorts {
	readonly secrets: ExtensionSecrets;
	readonly storage: Pick<ExtensionStorage, "get" | "set">;
	/** Every open Workspace's facts (the folder the machine's). */
	workspaces(): readonly WorkspaceInfo[];
	places(workspace: string): Promise<ServicePlaces>;
	theme(): PublishedTheme | undefined;
	/** The Editor's font: DevHub's monospace family and size. */
	font(): { readonly family: string; readonly size: number };
	/** An extension that may run, as the broker was given it; `undefined` once it may not. */
	extension(repository: string): BrokerExtension | undefined;
	/** What the extension says, as a notice of its own (`report`). */
	notify(
		repository: string,
		name: string,
		kind: "info" | "warning" | "error",
		text: string,
	): void;
	/** What it asks the person, drawn under its name. */
	readonly questions: Pick<Questions, "ask">;
	/** Whether what it asks is of a command of its the person ran. */
	readonly commands: Pick<ExtensionCommands, "actOf">;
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
		split?: OpenSplit,
	): Promise<void>;
	/**
	 * The extension's page shown in the Workspace, where its every page is
	 * shown (beside its Agent, or in its own view), opened if need be
	 * (`show_page:<owner/repo>`'s path); refuses an extension with no page.
	 */
	showPage(workspace: string, repository: string): Promise<void>;
	/** The Workspace's container attachment (`attachContainer`); refuses what it cannot find or what mounts nothing of the folder. `agreed` asks the person where it changes anything; false: they did not agree. */
	attachContainer(
		workspace: string,
		ref: ContainerRef,
		agreed: (question: string) => Promise<boolean>,
	): Promise<boolean>;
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
	/** A window of the Workspace's terminal running `argv` in one of its places. */
	runTerminal(
		workspace: string,
		argv: readonly string[],
		options: TerminalRunArgs[2],
	): Promise<void>;
	/**
	 * A `pane` command (`devhub --tell pane …`'s words), as the person: what
	 * it said, and its data. On `workspace` unless the words name one, else
	 * on the Workspace on screen.
	 */
	runPane(
		words: readonly string[],
		workspace: string | undefined,
	): Promise<{ readonly message: string; readonly data: unknown }>;
}

/** The longest link `links.open` follows: a file's path, percent-encoded, with room. */
export const MAX_LINK_LENGTH = 8192;

const { text, list, record, options } = argumentReaders(
	(why) => new Error(why),
);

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

	/** Ask the person for `repository`: of their act, or by itself. */
	#ask(
		repository: string,
		asked: Omit<Parameters<Questions["ask"]>[0], "act">,
	): Promise<GivenAnswer> {
		const { commands, questions } = this.#ports;
		return questions.ask({ ...asked, act: commands.actOf(repository) });
	}

	/**
	 * The member's answer for the part `params` names, which runs in `place`
	 * (`undefined`: nowhere main has a host of).
	 */
	async call(
		params: MainServiceParams,
		place: PartPlace | undefined,
	): Promise<JsonValue> {
		this.#refuseBeyond(params, place);
		const { args } = params;
		const ports = this.#ports;
		const title =
			ports.extension(params.repository)?.manifest.name ?? params.repository;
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
				const answers = list(args[1], "the answers").map((one) =>
					record(one, "an answer"),
				);
				// Its ids are its own, any JSON: the rows answer by number.
				const word = wordOf(
					await this.#ask(params.repository, {
						who: title,
						title,
						question: text(args[0], "the question"),
						rows: answers.map((one, index) => ({
							word: String(index),
							label: text(one["label"], "a label"),
						})),
					}),
				);
				return word === undefined
					? null
					: (answers[Number(word)]?.["id"] ?? null);
			}
			case "ui.input": {
				const answer = await this.#ask(params.repository, {
					who: title,
					title,
					question: text(args[0], "the prompt"),
					rows: [],
					input: { default: typeof args[1] === "string" ? args[1] : "" },
				});
				return typedAnswer(answer) ?? null;
			}
			case "ui.pick": {
				const rows = list(args[0], "the items").map((one) =>
					record(one, "an item"),
				);
				const word = wordOf(
					await this.#ask(params.repository, {
						who: title,
						title,
						question: "",
						rows: rows.map((one, index) => ({
							word: String(index),
							label: text(one["label"], "a label"),
							...(typeof one["description"] === "string"
								? { detail: one["description"] }
								: {}),
						})),
					}),
				);
				return word === undefined
					? null
					: (rows[Number(word)]?.["value"] ?? null);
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
			case "clipboard.write":
				await ports.writeClipboard(text(args[0], "the text"));
				return null;
			case "layout.pane": {
				const answer = await ports.runPane(
					// Read by the broker.
					args[0] as readonly string[],
					// A part of a Workspace's place acts on that Workspace; a `ui`
					// part, which serves them all, on the one on screen.
					params.role === "ui" ? undefined : (params.workspace ?? undefined),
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
				if (!isWebAddress(parsed)) {
					throw new Error(
						`browser.open takes http and https URLs, not ${parsed.protocol}`,
					);
				}
				await ports.openExternal(parsed.href);
				return null;
			}
			case "browser.pickElement": {
				const picked = await ports.pickElement(
					text(args[0], "the Workspace's id"),
					title,
				);
				return picked === undefined ? null : (picked as unknown as JsonValue);
			}
			case "workspace.terminal.run": {
				// Read by the broker, with where it may run (`broker/programs.ts`).
				await ports.runTerminal(...(args as unknown as TerminalRunArgs));
				return null;
			}
			case "workspace.attachContainer": {
				const id = text(args[0], "the Workspace's id");
				const ref = record(args[1], "the container's ref");
				const attached = await ports.attachContainer(
					id,
					containerRef(ref),
					async (question) =>
						wordOf(
							await this.#ask(params.repository, {
								who: title,
								title: `${title}: コンテナに接続`,
								question,
								rows: [
									{ word: "attach", label: "接続", english: "Attach" },
									{
										word: "cancel",
										label: "キャンセル",
										english: "Cancel",
										refuses: true,
									},
								],
							}),
						) === "attach",
				);
				if (!attached)
					throw new Error(
						"The person did not agree to attach the container: the Workspace's toolchain is as it was. Ask again only when they want it.",
					);
				return null;
			}
			case "agents.beside": {
				return ports.agentBeside(text(args[0], "the Workspace's id")) ?? null;
			}
			case "agents.list": {
				return ports
					.agentsOf(text(args[0], "the Workspace's id"))
					.map((one) => ({ ...one }));
			}
			case "agents.send": {
				ports.sendToAgent(
					text(args[0], "the Agent's id"),
					text(args[1], "the text"),
				);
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
				if (!parsed.ok) throw notALink(url, parsed.problem);
				await ports.openDevhubLink(url);
				return null;
			}
			case "workspace.editor.open": {
				const id = text(args[0], "the Workspace's id");
				const how = options(args[2]);
				const split = how["split"];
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
				// The machine's name of it, which the broker asked for (`ext/files`).
				const file = text(args[1], "the file");
				const at =
					how["at"] === undefined || how["at"] === null
						? undefined
						: record(how["at"], "at");
				await ports.openInEditor(
					id,
					file,
					at === undefined
						? undefined
						: {
								line: Number(at["lineNumber"]),
								column: Number(at["column"]),
							},
					how["reveal"] === true,
					...(split === undefined || split === null
						? []
						: [split as OpenSplit]),
				);
				return null;
			}
			// A page that is open already: the broker names its Workspace.
			case "page.reveal":
			case "pages.show":
				await ports.showPage(
					text(args[0], "the Workspace's id"),
					params.repository,
				);
				return null;
			case "workspace.editor.read": {
				// No buffer of it on the Editor page (the broker asked first): the disk's.
				const [id, named] = args as readonly [string, string];
				const places = await ports.places(id);
				const reach = await partFiles(places, params.role);
				// Read where it really is: the file that was looked at.
				const found = await reach(named, "machine");
				if ("beyond" in found) throw new Error(found.beyond);
				return { text: await textOnDisk(places.machine, found.real, named) };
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

	/**
	 * Refuse a member that names a Workspace, or an Agent of one, its caller
	 * may not name: what `API_MEMBERS` says its first argument is decides
	 * which, and a `pane` line names its Workspace in its words. Asked of
	 * every member before any runs, so none asks it again.
	 */
	#refuseBeyond(params: MainServiceParams, place: PartPlace | undefined): void {
		const { member, args, reach } = params;
		const named = args[0];
		if (member === "layout.pane") {
			const line = readPaneLine(named as readonly string[]);
			if (line?.workspace != null)
				this.#refuseOther(params, place, line.workspace);
			// The questions are the window's: every Workspace's, a `ui` part's to see.
			if (line?.wholeWindow === true && params.role !== "ui")
				this.#refuseOther(params, place, undefined);
			return;
		}
		// The broker names the Workspace the page is open in, not the page.
		const kind =
			member === "page.reveal" ? "served" : memberNamed(member)?.takes[0];
		switch (kind) {
			case "workspace":
				this.#refuseOther(params, place, text(named, "the Workspace's id"));
				return;
			case "served": {
				const workspace = text(named, "the Workspace's id");
				if (!reach.includes(workspace))
					throw refused(
						`${workspace} is not a Workspace this part serves, so ${member} cannot reach it`,
					);
				return;
			}
			case "agent": {
				const agent = text(named, "the Agent's id");
				const home = this.#ports.workspaceOfAgent(agent);
				if (home === undefined || !reach.includes(home))
					throw refused(
						`${agent} is not an Agent of a Workspace this part serves`,
					);
				return;
			}
			default:
				return;
		}
	}

	/**
	 * Refuse the member in `workspace` (`undefined`: in the whole window)
	 * unless it is the caller's own, or the caller has `workspaces`.
	 */
	#refuseOther(
		params: MainServiceParams,
		place: PartPlace | undefined,
		workspace: string | undefined,
	): void {
		const { repository, role, member } = params;
		// Its own needs no more, an extension on its way out included, whose
		// last act may be to keep something.
		if (workspace !== undefined && isOwnWorkspace(params, workspace)) return;
		const extension = this.#ports.extension(repository);
		if (extension === undefined || place === undefined)
			throw refused(
				`${member} was not done in ${workspace ?? "the window"}: ${
					extension === undefined
						? `${repository} is not installed and enabled any more`
						: `the ${role} part of ${repository} has no host running`
				}`,
			);
		const caller = {
			extension,
			role,
			workspace: params.workspace,
			place,
			label: `${role}@${partPlaceLabel(place)}`,
		};
		const refusal =
			workspace === undefined
				? capabilityRefusal(
						caller,
						`${member} in the whole window`,
						"workspaces",
					)
				: workspaceRefusal(caller, member, workspace);
		if (refusal !== undefined) throw refusal;
	}

	/** Which of `files` a part of `role` reaches, named in the other place (`ext/files`). */
	async files(
		workspace: string,
		role: PartRole,
		files: readonly string[],
		to: "machine" | "place",
	): Promise<readonly PartFile[]> {
		const reach = await partFiles(await this.#ports.places(workspace), role);
		return Promise.all(
			files.map(async (file) => {
				const found = await reach(file, to);
				return "beyond" in found ? found : { file: found.file };
			}),
		);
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
		info: WorkspaceInfo,
	): Promise<JsonValue | undefined> {
		const folder = await this.#named(params.role, info, info.folder);
		return folder === undefined ? undefined : { ...info, folder };
	}

	/** `path` (the machine's) as `role`'s place names it; `undefined` when not there. */
	async #named(
		role: MainServiceParams["role"],
		info: WorkspaceInfo,
		path: string,
	): Promise<string | undefined> {
		if (role !== "toolchain") return path;
		const { toolchain } = await this.#ports.places(info.id);
		return toolchain.paths.toToolchain(path);
	}
}
