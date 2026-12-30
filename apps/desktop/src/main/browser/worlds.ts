/**
 * Which of a page's JavaScript worlds an Agent may reach: the page's own, and
 * worlds it made itself, never Electron's nor DevHub's (`docs/browser.md`,
 * "Worlds", has what an Agent did there before this, and each rule). In
 * Electron's `ipcRenderer` is in scope, so code there speaks to DevHub's
 * `ipcMain`.
 *
 * Every command is read for the worlds it names, and the events of a world that
 * is not the Agent's are not told.
 */

import { isWebUrl } from "../../model/outsideLinks.js";
import { joined } from "../../model/japaneseSpacing.js";
import { DEVHUB_WORLDS } from "./devhubWorlds.js";

/** The isolated world Electron runs its sandbox bundle and a preload in. */
export const ELECTRON_WORLD = "Electron Isolated Context";

/** `<isolate>.<context>.<ordinal>`, of an object or a call frame. */
const REMOTE_ID = /^-?\d+\.(\d+)\.\d+$/u;

/** Those of a remote object. */
const OBJECT_KEYS = new Set([
	"objectId",
	"prototypeObjectId",
	"promiseObjectId",
	"errorObjectId",
]);

/** Those of an execution context, by its number. */
const CONTEXT_KEYS = new Set(["executionContextId", "contextId"]);

/**
 * What each command that takes JavaScript, or names a world or a place in one,
 * may carry: every parameter of `Runtime`, `Debugger` and `HeapProfiler`, read
 * in the protocol, and of the other domains' commands that take code or a
 * context. **It allows; it does not forbid.** A parameter that is not here is
 * refused, and so is one of `IN_A_WORLD` on a command that is not here: what
 * Chromium adds is refused until somebody has read which world it acts in.
 *
 * Read for: the world is the page's own when the command names none
 * (`Runtime.evaluate`), or is judged by what names it (`namedWorlds`, a script
 * told to the Agent). Left out: `includeCommandLineAPI` (`COMMAND_LINE_API`),
 * and a `condition` on a function's call, which runs where the function is from
 * and not where it was found.
 */
export const WORLD_COMMANDS: Readonly<Record<string, readonly string[]>> = {
	"DOM.resolveNode": [
		"nodeId",
		"backendNodeId",
		"objectGroup",
		"executionContextId",
	],
	"Debugger.continueToLocation": ["location", "targetCallFrames"],
	"Debugger.disable": [],
	"Debugger.disassembleWasmModule": ["scriptId"],
	"Debugger.enable": ["maxScriptsCacheSize"],
	"Debugger.evaluateOnCallFrame": [
		"callFrameId",
		"expression",
		"objectGroup",
		"silent",
		"returnByValue",
		"generatePreview",
		"throwOnSideEffect",
		"timeout",
	],
	"Debugger.getPossibleBreakpoints": ["start", "end", "restrictToFunction"],
	"Debugger.getScriptSource": ["scriptId"],
	"Debugger.getStackTrace": ["stackTraceId"],
	"Debugger.getWasmBytecode": ["scriptId"],
	"Debugger.nextWasmDisassemblyChunk": ["streamId"],
	"Debugger.pause": [],
	"Debugger.pauseOnAsyncCall": ["parentStackTraceId"],
	"Debugger.removeBreakpoint": ["breakpointId"],
	"Debugger.restartFrame": ["callFrameId", "mode"],
	"Debugger.resume": ["terminateOnResume"],
	"Debugger.searchInContent": ["scriptId", "query", "caseSensitive", "isRegex"],
	"Debugger.setAsyncCallStackDepth": ["maxDepth"],
	"Debugger.setBlackboxExecutionContexts": ["uniqueIds"],
	"Debugger.setBlackboxPatterns": ["patterns", "skipAnonymous"],
	"Debugger.setBlackboxedRanges": ["scriptId", "positions"],
	"Debugger.setBreakpoint": ["location", "condition"],
	"Debugger.setBreakpointByUrl": [
		"lineNumber",
		"url",
		"urlRegex",
		"scriptHash",
		"columnNumber",
		"condition",
	],
	"Debugger.setBreakpointOnFunctionCall": ["objectId"],
	"Debugger.setBreakpointsActive": ["active"],
	"Debugger.setInstrumentationBreakpoint": ["instrumentation"],
	"Debugger.setPauseOnExceptions": ["state"],
	"Debugger.setScriptSource": [
		"scriptId",
		"scriptSource",
		"dryRun",
		"allowTopFrameEditing",
	],
	"Debugger.setSkipAllPauses": ["skip"],
	"Debugger.setVariableValue": [
		"scopeNumber",
		"variableName",
		"newValue",
		"callFrameId",
	],
	"Debugger.stepInto": ["breakOnAsyncCall", "skipList"],
	"Debugger.stepOut": [],
	"Debugger.stepOver": ["skipList"],
	"HeapProfiler.collectGarbage": [],
	"HeapProfiler.disable": [],
	"HeapProfiler.enable": [],
	"HeapProfiler.getHeapObjectId": ["objectId"],
	"HeapProfiler.getObjectByHeapObjectId": ["objectId", "objectGroup"],
	"HeapProfiler.getSamplingProfile": [],
	"HeapProfiler.startSampling": [
		"samplingInterval",
		"includeObjectsCollectedByMajorGC",
		"includeObjectsCollectedByMinorGC",
	],
	"HeapProfiler.startTrackingHeapObjects": ["trackAllocations"],
	"HeapProfiler.stopSampling": [],
	"HeapProfiler.stopTrackingHeapObjects": [
		"reportProgress",
		"treatGlobalObjectsAsRoots",
		"captureNumericValue",
		"exposeInternals",
	],
	"HeapProfiler.takeHeapSnapshot": [
		"reportProgress",
		"treatGlobalObjectsAsRoots",
		"captureNumericValue",
		"exposeInternals",
	],
	"Page.addScriptToEvaluateOnNewDocument": [
		"source",
		"worldName",
		"runImmediately",
	],
	"Page.createIsolatedWorld": ["frameId", "worldName", "grantUniveralAccess"],
	"Page.reload": ["ignoreCache", "scriptToEvaluateOnLoad", "loaderId"],
	"Runtime.addBinding": ["name", "executionContextId", "executionContextName"],
	"Runtime.awaitPromise": [
		"promiseObjectId",
		"returnByValue",
		"generatePreview",
	],
	"Runtime.callFunctionOn": [
		"functionDeclaration",
		"objectId",
		"arguments",
		"silent",
		"returnByValue",
		"generatePreview",
		"userGesture",
		"awaitPromise",
		"executionContextId",
		"objectGroup",
		"throwOnSideEffect",
		"uniqueContextId",
		"serializationOptions",
	],
	"Runtime.compileScript": [
		"expression",
		"sourceURL",
		"persistScript",
		"executionContextId",
	],
	"Runtime.disable": [],
	"Runtime.discardConsoleEntries": [],
	"Runtime.enable": [],
	"Runtime.evaluate": [
		"expression",
		"objectGroup",
		"silent",
		"contextId",
		"returnByValue",
		"generatePreview",
		"userGesture",
		"awaitPromise",
		"throwOnSideEffect",
		"timeout",
		"disableBreaks",
		"replMode",
		"allowUnsafeEvalBlockedByCSP",
		"uniqueContextId",
		"serializationOptions",
	],
	"Runtime.getExceptionDetails": ["errorObjectId"],
	"Runtime.getHeapUsage": [],
	"Runtime.getIsolateId": [],
	"Runtime.getProperties": [
		"objectId",
		"ownProperties",
		"accessorPropertiesOnly",
		"generatePreview",
		"nonIndexedPropertiesOnly",
	],
	"Runtime.globalLexicalScopeNames": ["executionContextId"],
	"Runtime.queryObjects": ["prototypeObjectId", "objectGroup"],
	"Runtime.releaseObject": ["objectId"],
	"Runtime.releaseObjectGroup": ["objectGroup"],
	"Runtime.removeBinding": ["name"],
	"Runtime.runIfWaitingForDebugger": [],
	"Runtime.runScript": [
		"scriptId",
		"executionContextId",
		"objectGroup",
		"silent",
		"returnByValue",
		"generatePreview",
		"awaitPromise",
	],
	"Runtime.setAsyncCallStackDepth": ["maxDepth"],
	"Runtime.setCustomObjectFormatterEnabled": ["enabled"],
	"Runtime.setMaxCallStackSizeToCapture": ["size"],
	"Runtime.terminateExecution": [],
	// A graph's id, in Web Audio's own numbering: no execution context.
	"WebAudio.getRealtimeData": ["contextId"],
};

/** The parameters that are JavaScript, or name a world or a place in one. */
const IN_A_WORLD: ReadonlySet<string> = new Set([
	...CONTEXT_KEYS,
	"uniqueContextId",
	"uniqueIds",
	"callFrameId",
	"scriptId",
	"scriptHash",
	"urlRegex",
	"worldName",
	"executionContextName",
	"expression",
	"functionDeclaration",
	"condition",
	"scriptSource",
	"scriptToEvaluateOnLoad",
]);

/**
 * The console's helpers (`getEventListeners`, `$0`, …) answer with objects
 * of whatever world they find them in, so no command is given them.
 */
const COMMAND_LINE_API = "includeCommandLineAPI";

interface Context {
	readonly id?: unknown;
	readonly name?: unknown;
	readonly uniqueId?: unknown;
	readonly auxData?: { readonly isDefault?: unknown; readonly type?: unknown };
}

interface SessionWorlds {
	/** Whether the Agent may reach each context heard of. */
	readonly contexts: Map<number, boolean>;
	readonly unique: Map<string, boolean>;
	/** By id: whether each script heard of is of a world the Agent may reach. */
	readonly scripts: Map<string, boolean>;
	/** `false` once a script of a refused world has it. */
	readonly urls: Map<string, boolean>;
	/** Pauses resumed here, whose `Debugger.resumed` is not told either. */
	resumes: number;
}

/** `resume`: kept, and the mux resumes the pause it was. */
export type EventVerdict = "tell" | "keep" | "resume";

export interface CommandReading {
	/** So the contexts must be known first (Runtime enabled). */
	readonly namesContext: boolean;
}

export class PageWorlds {
	private readonly sessions = new Map<string, SessionWorlds>();
	/** Those an Agent created, on any session of this page. */
	private readonly agentWorlds = new Set<string>();
	/** Of worlds that are not the Agent's. */
	private readonly refusedNames = new Set<string>([
		ELECTRON_WORLD,
		...DEVHUB_WORLDS,
	]);

	private session(key: string): SessionWorlds {
		let one = this.sessions.get(key);
		if (one === undefined) {
			one = {
				contexts: new Map(),
				unique: new Map(),
				scripts: new Map(),
				urls: new Map(),
				resumes: 0,
			};
			this.sessions.set(key, one);
		}
		return one;
	}

	/** The debugger let go: every id is new from here. */
	clear(): void {
		this.sessions.clear();
	}

	/** A child session detached. */
	forget(key: string): void {
		this.sessions.delete(key);
	}

	private refusedWorld(name: string): boolean {
		return this.refusedNames.has(name) && !this.agentWorlds.has(name);
	}

	/** As Chromium described the context. */
	reachable(context: Context): boolean {
		const name = typeof context.name === "string" ? context.name : "";
		if (this.refusedWorld(name)) return false;
		if (name === ELECTRON_WORLD) return false;
		const aux = context.auxData;
		// No frame: a worker's own context, where no preload ever runs.
		if (aux === undefined || aux === null) return true;
		if (aux.isDefault === true) return true;
		return this.agentWorlds.has(name);
	}

	/** Read an event of session `key` (`""` the page's own) before anyone hears it. */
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
				const { scriptId, url } = params;
				if (typeof scriptId === "string")
					worlds.scripts.set(scriptId, !refused);
				if (typeof url === "string" && url !== "")
					worlds.urls.set(url, !refused && worlds.urls.get(url) !== false);
				return refused ? "keep" : "tell";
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
						worlds.scripts.get(location.scriptId) === false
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

	read(
		method: string,
		params: Readonly<Record<string, unknown>>,
	): CommandReading {
		return { namesContext: namedWorlds(method, params).length > 0 };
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
		const unread = unreadParameter(method, params);
		if (unread !== undefined) return unread;
		const world = (name: unknown): string | undefined =>
			typeof name === "string" && this.refusedWorld(name)
				? notInWorld(method, name, "ページのものでも、自分で作ったものでもない")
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
				return notInWorld(
					method,
					name,
					"使えるのはページ自身のワールドと、自分で作ったワールドだけ",
				);
		}
		if (method === "Debugger.setBreakpointByUrl") {
			const { url } = params;
			if (typeof url === "string" && worlds.urls.get(url) === false)
				return refusal(method, NOT_PAGE_SCRIPT);
			// Its JavaScript runs in the frame that breaks, before any pause is
			// told: only where the place is known to be in the page's worlds. An
			// address of the web that a script of theirs has is; a pattern or a
			// hash may be any world's, and a name a script gave itself
			// (`sourceURL`) may be another world's script's too.
			if (
				params["condition"] !== undefined &&
				!(
					typeof url === "string" &&
					isWebUrl(url) &&
					worlds.urls.get(url) === true
				)
			)
				return NO_CONDITION;
		}
		for (const { by, value } of namedWorlds(method, params)) {
			if (
				(by === "context" && worlds.contexts.get(value) !== true) ||
				(by === "unique" && worlds.unique.get(value) !== true)
			)
				return refusal(method, `実行コンテキスト ${String(value)}`);
			if (by === "frame" && !this.remoteIdReachable(worlds, value))
				return refusal(method, "ページのものでないワールドのコールフレーム");
			if (by === "object" && !this.remoteIdReachable(worlds, value))
				return refusal(method, NOT_PAGE_OBJECT);
		}
		// A script is the Agent's to name once it was told of it. One it compiled
		// itself (`Runtime.compileScript`) is told only while Debugger is on:
		// `Runtime.runScript` takes no other.
		const compiled = method === "Runtime.runScript";
		let why: string | undefined;
		walk(params, (key, value) => {
			if (
				key === "scriptId" &&
				typeof value === "string" &&
				!(worlds.scripts.get(value) ?? compiled)
			)
				why ??= refusal(method, NOT_PAGE_SCRIPT);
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
	): { readonly reason: string; readonly objectId: string } | undefined {
		if (method !== "HeapProfiler.getObjectByHeapObjectId") return undefined;
		const objectId = (answer as { result?: { objectId?: unknown } } | undefined)
			?.result?.objectId;
		if (typeof objectId !== "string") return undefined;
		if (this.remoteIdReachable(this.session(key), objectId)) return undefined;
		return {
			reason: refusal(method, NOT_PAGE_OBJECT),
			objectId,
		};
	}

	private refusedId(worlds: SessionWorlds, id: unknown): boolean {
		return typeof id === "number" && worlds.contexts.get(id) === false;
	}

	/** Its context is one heard of and reachable. */
	private remoteIdReachable(worlds: SessionWorlds, id: unknown): boolean {
		if (typeof id !== "string") return false;
		const context = REMOTE_ID.exec(id)?.[1];
		if (context === undefined) return false;
		return worlds.contexts.get(Number(context)) === true;
	}
}

type NamedWorld =
	| { readonly by: "context"; readonly value: number }
	| { readonly by: "unique" | "frame" | "object"; readonly value: string };

/** Wherever in its parameters. */
function namedWorlds(
	method: string,
	params: Readonly<Record<string, unknown>>,
): NamedWorld[] {
	const named: NamedWorld[] = [];
	walk(params, (key, value) => {
		if (key === "uniqueIds" && Array.isArray(value))
			for (const one of value) named.push({ by: "unique", value: String(one) });
		if (typeof value === "number") {
			if (CONTEXT_KEYS.has(key)) named.push({ by: "context", value });
		} else if (typeof value !== "string") return;
		else if (key === "uniqueContextId") named.push({ by: "unique", value });
		else if (key === "callFrameId") named.push({ by: "frame", value });
		else if (
			OBJECT_KEYS.has(key) &&
			// A heap id, of no world until the object is wrapped (`refuseAnswer`).
			method !== "HeapProfiler.getObjectByHeapObjectId"
		)
			named.push({ by: "object", value });
	});
	return named;
}

const WORLDS_DOC = '(docs/browser.md の "Worlds")';

const notInWorld = (method: string, name: string, why: string): string =>
	`${method} はワールド "${name}" には使えない。${why} ${WORLDS_DOC}。`;

/** Not one that was read (`WORLD_COMMANDS`). */
function unreadParameter(
	method: string,
	params: Readonly<Record<string, unknown>>,
): string | undefined {
	const takes = Object.hasOwn(WORLD_COMMANDS, method)
		? WORLD_COMMANDS[method]
		: undefined;
	for (const [name, value] of Object.entries(params)) {
		if (value === undefined) continue;
		if (name === COMMAND_LINE_API) {
			if (value === false) continue;
			return `${method} の ${name} は使えない。コンソールの補助関数は、${NOT_PAGE_OBJECT}まで渡すため ${WORLDS_DOC}。付けずに送る。要素のリスナーは DOMDebugger.getEventListeners で読む。`;
		}
		if (takes === undefined ? !IN_A_WORLD.has(name) : takes.includes(name))
			continue;
		if (name === "condition") return NO_CONDITION;
		return `${method} の ${name} は使えない。どのワールドで働くかを DevHub が知らない引数は送らない ${WORLDS_DOC}。付けずに送る。`;
	}
	return undefined;
}

function refusal(method: string, what: string): string {
	return `${joined(method, "は", what, "には使えない")}。エージェントが届くのはページ自身の JavaScript のワールドと自分で作ったワールドだけで、Electron のワールドには届かない ${WORLDS_DOC}。`;
}

const NO_CONDITION =
	'ブレークポイントの condition は使えない。使えるのは、場所がページ自身のスクリプトに決まるときだけ: Debugger.enable のあと Debugger.scriptParsed が伝えた http(s) の url を Debugger.setBreakpointByUrl にそのまま渡すか、その scriptId を Debugger.setBreakpoint に渡す。urlRegex、scriptHash、まだ読み込まれていない url、Debugger.setBreakpointOnFunctionCall には condition を付けず、止まったところで Debugger.evaluateOnCallFrame で確かめる (docs/browser.md の "Worlds")。';
const NOT_PAGE_SCRIPT = "ページのものでないワールドのスクリプト";
const NOT_PAGE_OBJECT = "ページのものでないワールドのオブジェクト";

/** However deep. */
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
