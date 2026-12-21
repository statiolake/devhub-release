/**
 * Which of a page's JavaScript worlds an Agent may reach: the page's own,
 * and worlds it made itself — never Electron's (`docs/browser.md`,
 * "Worlds").
 *
 * Electron runs its own sandbox bundle, and a tab's one preload of
 * DevHub's (`preload/tabPage.ts`), in an isolated world of the page's
 * frame ("Electron Isolated Context") where `ipcRenderer` is in scope.
 * Measured on this Electron, before this module, when every tab had a
 * preload of DevHub's that used it: an Agent over the CDP endpoint saw that
 * world in `Runtime.executionContextCreated`, evaluated in it by `contextId`
 * and by `uniqueContextId`, resolved a node into it (`DOM.resolveNode` with
 * `executionContextId`) and called functions there, named a binding into it
 * (`Runtime.addBinding` with `executionContextName`) — and, with a
 * breakpoint in that world's script (`Debugger.setBreakpointByUrl`),
 * `Debugger.evaluateOnCallFrame` ran `ipcRenderer.send` and
 * `ipcRenderer.invoke`, which reached handlers on DevHub's `ipcMain`.
 *
 * So every command is read for the worlds it names, and the events of a
 * world that is not the Agent's are not told:
 *
 * - A context, by `contextId`, `executionContextId` or `uniqueContextId`,
 *   must be one the mux has heard of and the Agent may reach: a frame's
 *   main world (`auxData.isDefault`), a context with no frame (a worker's),
 *   or a world the Agent named (`Page.createIsolatedWorld`,
 *   `Page.addScriptToEvaluateOnNewDocument`'s `worldName`).
 * - A remote object (`objectId` and its kin) and a call frame
 *   (`callFrameId`) carry their context — V8 spells them
 *   `<isolate>.<context>.<n>` — and are held to the same rule, so an object
 *   that came from another world (`HeapProfiler.getObjectByHeapObjectId`, a
 *   listener's handler) is never acted on.
 * - A script of a refused world (`scriptId`, or its URL to
 *   `Debugger.setBreakpointByUrl`) is not breakable, readable or editable,
 *   and a pause in one is resumed at once and never told.
 * - A world name that is Electron's, or another refused world's, is not the
 *   Agent's to create, to run scripts in, or to bind into.
 *
 * Pure: the mux asks it (`debuggerMux.ts`), and a test holds it.
 */

import { PROMPT_WORLD_NAME } from "../../ipc/tabPage.js";
import { sentence } from "../../model/schema.js";
import { DEVHUB_WORLD } from "./elementIdentity.js";

/** The name Electron gives the isolated world its preload and sandbox bundle run in. */
export const ELECTRON_WORLD = "Electron Isolated Context";

/** V8's remote object and call frame ids: `<isolate>.<context>.<ordinal>`. */
const REMOTE_ID = /^-?\d+\.(\d+)\.\d+$/u;

/** The keys whose value is a Runtime remote object id. */
const OBJECT_KEYS = new Set([
	"objectId",
	"prototypeObjectId",
	"promiseObjectId",
]);

/** The keys whose value names an execution context by its number. */
const CONTEXT_KEYS = new Set(["executionContextId", "contextId"]);

interface Context {
	readonly id?: unknown;
	readonly name?: unknown;
	readonly uniqueId?: unknown;
	readonly auxData?: { readonly isDefault?: unknown; readonly type?: unknown };
}

interface SessionWorlds {
	/** Every context heard of, and whether the Agent may reach it. */
	readonly contexts: Map<number, boolean>;
	readonly unique: Map<string, boolean>;
	/** Scripts, and their URLs, of refused worlds. */
	readonly scripts: Set<string>;
	readonly urls: Set<string>;
	/** Pauses resumed here, whose `Debugger.resumed` is not told either. */
	resumes: number;
}

/** What to do with an event: tell it, or keep it — and resume a pause it was. */
export type EventVerdict = "tell" | "keep" | "resume";

/** What a command needs before it is judged. */
export interface CommandReading {
	/** It names a context, so the contexts must be known (Runtime enabled). */
	readonly namesContext: boolean;
}

export class PageWorlds {
	private readonly sessions = new Map<string, SessionWorlds>();
	/** World names an Agent created, on any session of this page. */
	private readonly agentWorlds = new Set<string>();
	/** Names of worlds that are not the Agent's. */
	private readonly refusedNames = new Set<string>([
		ELECTRON_WORLD,
		// DevHub's own, where the person's comments are named and found
		// (`elementIdentity.ts`): not an Agent's to join by name.
		DEVHUB_WORLD,
		// The world the tab preload borrows Chromium's `prompt` from
		// (`preload/tabPage.ts`): nothing of an Agent's.
		PROMPT_WORLD_NAME,
	]);

	private session(key: string): SessionWorlds {
		let one = this.sessions.get(key);
		if (one === undefined) {
			one = {
				contexts: new Map(),
				unique: new Map(),
				scripts: new Set(),
				urls: new Set(),
				resumes: 0,
			};
			this.sessions.set(key, one);
		}
		return one;
	}

	/** Forget everything: the debugger let go, and every id is new from here. */
	clear(): void {
		this.sessions.clear();
	}

	/** Forget one child session (it detached). */
	forget(key: string): void {
		this.sessions.delete(key);
	}

	/** Whether an Agent may reach a context, as Chromium described it. */
	reachable(context: Context): boolean {
		const name = typeof context.name === "string" ? context.name : "";
		if (this.refusedNames.has(name) && !this.agentWorlds.has(name))
			return false;
		if (name === ELECTRON_WORLD) return false;
		const aux = context.auxData;
		// No frame: a worker's own context, where no preload ever runs.
		if (aux === undefined || aux === null) return true;
		if (aux.isDefault === true) return true;
		return this.agentWorlds.has(name);
	}

	/**
	 * Read an event of session `key` (`""` the page's own) before anyone
	 * hears it: `keep` for one of a world the Agent may not reach,
	 * `resume` for a pause in one (kept, and the mux resumes it).
	 */
	event(
		method: string,
		params: Record<string, unknown>,
		key: string,
	): EventVerdict {
		const worlds = this.session(key);
		switch (method) {
			case "Runtime.executionContextCreated": {
				const context = (params["context"] ?? {}) as Context;
				const allowed = this.reachable(context);
				if (typeof context.id === "number")
					worlds.contexts.set(context.id, allowed);
				if (typeof context.uniqueId === "string")
					worlds.unique.set(context.uniqueId, allowed);
				if (!allowed && typeof context.name === "string" && context.name !== "")
					this.refusedNames.add(context.name);
				return allowed ? "tell" : "keep";
			}
			case "Runtime.executionContextDestroyed":
			case "Runtime.consoleAPICalled":
			case "Runtime.bindingCalled":
				return this.refusedId(worlds, params["executionContextId"])
					? "keep"
					: "tell";
			case "Runtime.exceptionThrown": {
				const details = params["exceptionDetails"] as
					| { executionContextId?: unknown }
					| undefined;
				return this.refusedId(worlds, details?.executionContextId)
					? "keep"
					: "tell";
			}
			case "Debugger.scriptParsed":
			case "Debugger.scriptFailedToParse": {
				const aux = params["executionContextAuxData"] as Context["auxData"];
				const refused =
					this.refusedId(worlds, params["executionContextId"]) ||
					(aux !== undefined &&
						aux !== null &&
						aux.isDefault !== true &&
						!worlds.contexts.get(params["executionContextId"] as number));
				if (!refused) return "tell";
				if (typeof params["scriptId"] === "string")
					worlds.scripts.add(params["scriptId"]);
				if (typeof params["url"] === "string" && params["url"] !== "")
					worlds.urls.add(params["url"]);
				return "keep";
			}
			case "Debugger.paused": {
				const frames = Array.isArray(params["callFrames"])
					? (params["callFrames"] as Array<Record<string, unknown>>)
					: [];
				const elsewhere = frames.some((frame) => {
					const location = frame["location"] as
						| { scriptId?: unknown }
						| undefined;
					if (
						typeof location?.scriptId === "string" &&
						worlds.scripts.has(location.scriptId)
					)
						return true;
					return !this.remoteIdReachable(worlds, frame["callFrameId"]);
				});
				if (!elsewhere) return "tell";
				worlds.resumes += 1;
				return "resume";
			}
			case "Debugger.resumed":
				if (worlds.resumes > 0) {
					worlds.resumes -= 1;
					return "keep";
				}
				return "tell";
			default:
				return "tell";
		}
	}

	/** Whether a command names a context, and so needs the contexts known first. */
	read(
		method: string,
		params: Readonly<Record<string, unknown>>,
	): CommandReading {
		let namesContext = false;
		walk(params, (key, value) => {
			if (
				(CONTEXT_KEYS.has(key) && typeof value === "number") ||
				(key === "uniqueContextId" && typeof value === "string") ||
				(key === "callFrameId" && typeof value === "string") ||
				(OBJECT_KEYS.has(key) &&
					typeof value === "string" &&
					method !== "HeapProfiler.getObjectByHeapObjectId")
			)
				namesContext = true;
		});
		return { namesContext };
	}

	/**
	 * Why a command of session `key` may not go, or `undefined` when it may.
	 * A world name it creates is the Agent's from here (before it goes: its
	 * context is announced before the command answers).
	 */
	refuse(
		method: string,
		params: Readonly<Record<string, unknown>>,
		key: string,
	): string | undefined {
		const worlds = this.session(key);
		const world = (name: unknown): string | undefined =>
			typeof name === "string" &&
			this.refusedNames.has(name) &&
			!this.agentWorlds.has(name)
				? `${method} はワールド "${name}" には使えない。ページのものでも、自分で作ったものでもない (docs/browser.md の "Worlds")。`
				: undefined;
		if (
			method === "Page.createIsolatedWorld" ||
			method === "Page.addScriptToEvaluateOnNewDocument"
		) {
			const name = params["worldName"];
			const refused = world(name);
			if (refused !== undefined) return refused;
			if (typeof name === "string" && name !== "") this.agentWorlds.add(name);
		}
		if (method === "Runtime.addBinding") {
			const name = params["executionContextName"];
			if (typeof name === "string" && !this.agentWorlds.has(name))
				return `${method} はワールド "${name}" には使えない。使えるのはページ自身のワールドと、自分で作ったワールドだけ (docs/browser.md の "Worlds")。`;
		}
		if (
			method === "Debugger.setBreakpointByUrl" &&
			typeof params["url"] === "string" &&
			worlds.urls.has(params["url"])
		)
			return refusal(method, NOT_PAGE_SCRIPT);
		let why: string | undefined;
		walk(params, (key, value) => {
			if (why !== undefined) return;
			if (CONTEXT_KEYS.has(key) && typeof value === "number") {
				if (worlds.contexts.get(value) !== true)
					why = refusal(method, `実行コンテキスト ${String(value)}`);
			} else if (key === "uniqueContextId" && typeof value === "string") {
				if (worlds.unique.get(value) !== true)
					why = refusal(method, `実行コンテキスト ${value}`);
			} else if (key === "callFrameId" && typeof value === "string") {
				if (!this.remoteIdReachable(worlds, value))
					why = refusal(method, "ページのものでないワールドのコールフレーム");
			} else if (
				OBJECT_KEYS.has(key) &&
				typeof value === "string" &&
				method !== "HeapProfiler.getObjectByHeapObjectId"
			) {
				if (!this.remoteIdReachable(worlds, value))
					why = refusal(method, NOT_PAGE_OBJECT);
			} else if (key === "scriptId" && typeof value === "string") {
				if (worlds.scripts.has(value)) why = refusal(method, NOT_PAGE_SCRIPT);
			}
		});
		return why;
	}

	/**
	 * Why a command's answer may not be handed over: it is an object of a
	 * world the Agent may not reach (`HeapProfiler.getObjectByHeapObjectId`
	 * wraps an object in its own context). Answers the object to release.
	 */
	refuseAnswer(
		method: string,
		answer: unknown,
		key: string,
	): { readonly why: string; readonly objectId: string } | undefined {
		if (method !== "HeapProfiler.getObjectByHeapObjectId") return undefined;
		const objectId = (answer as { result?: { objectId?: unknown } } | undefined)
			?.result?.objectId;
		if (typeof objectId !== "string") return undefined;
		if (this.remoteIdReachable(this.session(key), objectId)) return undefined;
		return {
			why: refusal(method, NOT_PAGE_OBJECT),
			objectId,
		};
	}

	private refusedId(worlds: SessionWorlds, id: unknown): boolean {
		return typeof id === "number" && worlds.contexts.get(id) === false;
	}

	/** A remote id's context is one heard of and reachable. */
	private remoteIdReachable(worlds: SessionWorlds, id: unknown): boolean {
		if (typeof id !== "string") return false;
		const context = REMOTE_ID.exec(id)?.[1];
		if (context === undefined) return false;
		return worlds.contexts.get(Number(context)) === true;
	}
}

function refusal(method: string, what: string): string {
	return `${sentence(method, "は", what, "には使えない")}。エージェントが届くのはページ自身の JavaScript のワールドと自分で作ったワールドだけで、Electron のワールドには届かない (docs/browser.md の "Worlds")。`;
}

const NOT_PAGE_SCRIPT = "ページのものでないワールドのスクリプト";
const NOT_PAGE_OBJECT = "ページのものでないワールドのオブジェクト";

/** Every key and value in a command's parameters, however deep. */
function walk(
	value: unknown,
	visit: (key: string, value: unknown) => void,
	depth = 0,
): void {
	if (depth > 8 || typeof value !== "object" || value === null) return;
	if (Array.isArray(value)) {
		for (const item of value) walk(item, visit, depth + 1);
		return;
	}
	for (const [key, inner] of Object.entries(value)) {
		visit(key, inner);
		walk(inner, visit, depth + 1);
	}
}
