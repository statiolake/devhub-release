/**
 * `devhub --tell browser …`: Playwright MCP's tools, as DevHub verbs an Agent
 * runs from Bash, on the page's `webContents.debugger` (`docs/browser.md`,
 * "The CLI").
 *
 * The verbs are Playwright MCP's, by name and by argument (`browser_click`
 * is `browser click --ref e6 [--element …]`), and so is the snapshot's
 * format, so an Agent that knows one uses the other without learning
 * anything. What DevHub does not do is wait: a verb does exactly what it
 * says when it is called — a click is a click at the element's centre now,
 * not after it has become "actionable", and its answer is the page as it is
 * the moment the click was dispatched. Waiting is a verb the Agent calls
 * (`wait-for`). Where Playwright MCP waits inside a tool, the docs say so.
 *
 * DevHub chooses every CDP command here; an Agent names verbs and refs,
 * never methods (`evaluate` runs the Agent's function inside the page, which
 * is the page's own reach). Each command still goes through the policy and
 * the on/off gate (`debuggerMux.ts`), so the CLI cannot reach further than the
 * CDP endpoint can. Every verb that acts goes through `BrowserControl.act`:
 * refused while the person has the browser or it is switched off for Agents.
 *
 * **Refs are stable**: `e<backendNodeId>`, Chromium's own id for a DOM node,
 * the same in every snapshot for as long as the node is in the page. A ref
 * whose node has gone is refused with "take a new snapshot", never resolved
 * to whatever is there now.
 */

import { containerWords } from "../../model/browserContainer.js";
import { browserModeLabel } from "../../model/browserModes.js";
import { type BrowserMode } from "../../model/browserModes.js";
import {
	fileSendingLabel,
	type BrowserFileSending,
} from "../../model/browserFiles.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { NotTheAgentsTurn, type AskAnswer } from "./control.js";
import type { MuxClient } from "./debuggerMux.js";
import { agentNavigable, notNavigableMessage } from "./policy.js";
import { runBrowserScript } from "./script.js";
import type { BrowserDownload, BrowserTab, WorkspaceBrowser } from "./types.js";

// ------------------------------------------------------------------ the verbs

export type BrowserCommand = { readonly tab?: number } & (
	| { readonly verb: "navigate"; readonly url: string }
	| { readonly verb: "navigate-back" }
	| { readonly verb: "navigate-forward" }
	| { readonly verb: "reload" }
	| { readonly verb: "snapshot" }
	| {
			readonly verb: "click";
			readonly ref: string;
			readonly element?: string;
			readonly double: boolean;
			readonly button: "left" | "right" | "middle";
			readonly modifiers: readonly Modifier[];
	  }
	| {
			readonly verb: "type";
			readonly ref: string;
			readonly element?: string;
			readonly text: string;
			readonly submit: boolean;
			readonly slowly: boolean;
	  }
	| { readonly verb: "press-key"; readonly key: string }
	| { readonly verb: "hover"; readonly ref: string; readonly element?: string }
	| {
			readonly verb: "drag";
			readonly startRef: string;
			readonly endRef: string;
			readonly startElement?: string;
			readonly endElement?: string;
	  }
	| {
			readonly verb: "select-option";
			readonly ref: string;
			readonly element?: string;
			readonly values: readonly string[];
	  }
	| { readonly verb: "fill-form"; readonly fields: readonly FormField[] }
	| {
			readonly verb: "wait-for";
			readonly time?: number;
			readonly text?: string;
			readonly textGone?: string;
			/** Until the page has loaded (`webContents.isLoading()` false). */
			readonly load: boolean;
			readonly handedBack: boolean;
	  }
	| {
			readonly verb: "tabs";
			readonly action: "list" | "new" | "close" | "select";
			readonly index?: number;
			readonly url?: string;
			readonly incognito: boolean;
			/** A container of the Agent's own by name, or `full`. */
			readonly container?: string;
			readonly background: boolean;
	  }
	| {
			readonly verb: "take-screenshot";
			readonly type: "png" | "jpeg";
			readonly filename?: string;
			readonly ref?: string;
			readonly element?: string;
			readonly fullPage: boolean;
	  }
	| {
			readonly verb: "evaluate";
			readonly function: string;
			readonly ref?: string;
			readonly element?: string;
	  }
	| { readonly verb: "console-messages" }
	| { readonly verb: "network-requests" }
	| {
			readonly verb: "handle-dialog";
			readonly accept: boolean;
			readonly promptText?: string;
	  }
	| {
			readonly verb: "file-upload";
			/** The file input; absent, the file chooser the page holds open. */
			readonly ref?: string;
			readonly paths: readonly string[];
	  }
	| { readonly verb: "downloads" }
	| { readonly verb: "resize"; readonly width: number; readonly height: number }
	| { readonly verb: "close" }
	| { readonly verb: "ask"; readonly text: string }
	| { readonly verb: "status" }
	| { readonly verb: "log" }
	| { readonly verb: "cdp-endpoint" }
	| {
			/** A script against the Playwright-like API (`script.ts`). */
			readonly verb: "run";
			/** Its name in stacks and the log: the file, or `stdin`. */
			readonly filename: string;
			/** Its text. Absent only before the file is read where the command ran. */
			readonly source?: string;
			readonly timeoutMs: number;
	  }
);

export type Modifier = "Alt" | "Control" | "Meta" | "Shift";

export interface FormField {
	readonly name: string;
	readonly type: "textbox" | "checkbox" | "radio" | "combobox" | "slider";
	readonly ref: string;
	readonly value: string;
}

/** Playwright MCP's tool, by DevHub verb: the mapping `docs/browser.md` tables. */
export const PLAYWRIGHT_TOOL: Readonly<Record<string, string>> = {
	navigate: "browser_navigate",
	"navigate-back": "browser_navigate_back",
	"navigate-forward": "browser_navigate_forward",
	snapshot: "browser_snapshot",
	click: "browser_click",
	type: "browser_type",
	"press-key": "browser_press_key",
	hover: "browser_hover",
	drag: "browser_drag",
	"select-option": "browser_select_option",
	"fill-form": "browser_fill_form",
	"wait-for": "browser_wait_for",
	tabs: "browser_tabs",
	"take-screenshot": "browser_take_screenshot",
	evaluate: "browser_evaluate",
	"console-messages": "browser_console_messages",
	"network-requests": "browser_network_requests",
	"handle-dialog": "browser_handle_dialog",
	"file-upload": "browser_file_upload",
	resize: "browser_resize",
	close: "browser_close",
};

/** What a verb answers: Playwright MCP's sections, and the data `--json` prints. */
export interface DriverAnswer {
	readonly message: string;
	readonly data: Record<string, unknown>;
}

/** Where the asking Agent runs: what it may be handed back as a file. */
export interface DriverCaller {
	readonly agentId: string;
	readonly agentName: string;
	/** On this Mac: files are written and read here. On a host, never. */
	readonly local: boolean;
	/** Where relative paths are, on this Mac. */
	readonly cwd: string;
	/**
	 * Aborts when the asking command goes away (interrupted, killed, its
	 * connection closed): its `ask` is withdrawn.
	 */
	readonly gone?: AbortSignal;
}

// -------------------------------------------------------------- the snapshot

interface AxValue {
	readonly value?: unknown;
}
export interface AxNode {
	readonly nodeId: string;
	readonly ignored?: boolean;
	readonly role?: AxValue;
	readonly name?: AxValue;
	readonly value?: AxValue;
	readonly properties?: readonly {
		readonly name: string;
		readonly value: AxValue;
	}[];
	readonly childIds?: readonly string[];
	readonly backendDOMNodeId?: number;
}

/** Roles that are structure only: not a line, their children are. */
const FLATTENED = new Set([
	"none",
	"presentation",
	"InlineTextBox",
	"LineBreak",
	"RootWebArea",
	"WebArea",
]);
/** Properties a line says, Playwright's way: `[checked]`, `[level=1]`. */
const SAID = [
	"checked",
	"disabled",
	"expanded",
	"level",
	"pressed",
	"selected",
];

/**
 * The accessibility tree as Playwright's aria snapshot: one `- role "name"`
 * line per node that means something, `[ref=eN]` on each with a DOM node, a
 * value after a colon, text as `- text: …`, children indented under a line
 * that ends in a colon. `url` gives a link its `- /url:` line.
 */
export function formatSnapshot(
	nodes: readonly AxNode[],
	links: ReadonlyMap<number, string> = new Map(),
): string {
	const byId = new Map(nodes.map((node) => [node.nodeId, node]));
	const out: string[] = [];
	const quote = (text: string) => JSON.stringify(text);
	const walk = (node: AxNode, depth: number): void => {
		const role = typeof node.role?.value === "string" ? node.role.value : "";
		const name =
			typeof node.name?.value === "string" ? node.name.value.trim() : "";
		const children = (node.childIds ?? [])
			.map((id) => byId.get(id))
			.filter((child): child is AxNode => child !== undefined);
		if (node.ignored === true || FLATTENED.has(role)) {
			for (const child of children) walk(child, depth);
			return;
		}
		const indent = "  ".repeat(depth);
		if (role === "StaticText") {
			if (name.length > 0) out.push(`${indent}- text: ${quote(name)}`);
			return;
		}
		// A container with no name and one child is only its child.
		if (role === "generic" && name.length === 0 && children.length <= 1) {
			for (const child of children) walk(child, depth);
			return;
		}
		const props = SAID.flatMap((key) => {
			const found = node.properties?.find((one) => one.name === key);
			const value = found?.value.value;
			if (value === undefined || value === false || value === "false")
				return [];
			return value === true || value === "true"
				? [`[${key}]`]
				: [`[${key}=${String(value)}]`];
		});
		const ref =
			node.backendDOMNodeId === undefined
				? ""
				: ` [ref=e${String(node.backendDOMNodeId)}]`;
		const value =
			node.value?.value !== undefined && String(node.value.value) !== ""
				? String(node.value.value)
				: undefined;
		const url =
			node.backendDOMNodeId === undefined
				? undefined
				: links.get(node.backendDOMNodeId);
		// A node whose only child is its own name as text says it once.
		const kids = children.filter(
			(child) =>
				!(
					child.role?.value === "StaticText" &&
					typeof child.name?.value === "string" &&
					child.name.value.trim() === name
				),
		);
		const head = `${indent}- ${role}${name.length > 0 ? ` ${quote(name)}` : ""}${props.length > 0 ? ` ${props.join(" ")}` : ""}${ref}`;
		const hasBody = kids.length > 0 || url !== undefined;
		out.push(
			value !== undefined && !hasBody
				? `${head}: ${quote(value)}`
				: hasBody
					? `${head}:`
					: head,
		);
		if (url !== undefined) out.push(`${indent}  - /url: ${url}`);
		for (const child of kids) walk(child, depth + 1);
	};
	const root = nodes[0];
	if (root !== undefined) walk(root, 0);
	return out.join("\n");
}

/** A ref's node id: `e123` is 123. */
export function refNode(ref: string): number {
	const match = /^e(\d+)$/u.exec(ref);
	if (match === null)
		throw new Error(
			`${ref} is not a ref: refs look like e123, from 'devhub --tell browser snapshot'.`,
		);
	return Number(match[1]);
}

// ----------------------------------------------------------------- the keys

interface KeyDefinition {
	readonly key: string;
	readonly code: string;
	readonly keyCode: number;
	readonly text?: string;
}

const NAMED_KEYS: Readonly<Record<string, KeyDefinition>> = {
	Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
	Tab: { key: "Tab", code: "Tab", keyCode: 9 },
	Escape: { key: "Escape", code: "Escape", keyCode: 27 },
	Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
	Delete: { key: "Delete", code: "Delete", keyCode: 46 },
	ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
	ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
	ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
	ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
	PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
	PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
	Home: { key: "Home", code: "Home", keyCode: 36 },
	End: { key: "End", code: "End", keyCode: 35 },
	Space: { key: " ", code: "Space", keyCode: 32, text: " " },
	" ": { key: " ", code: "Space", keyCode: 32, text: " " },
};

const MODIFIER_BITS: Readonly<Record<Modifier, number>> = {
	Alt: 1,
	Control: 2,
	Meta: 4,
	Shift: 8,
};

/** A key as Playwright names one: `Enter`, `a`, `Control+a`, `Shift+ArrowLeft`. */
export function parseKey(spec: string): {
	readonly key: KeyDefinition;
	readonly modifiers: number;
} {
	const parts = spec.split("+");
	const last = parts.pop() ?? "";
	let modifiers = 0;
	for (const part of parts) {
		const bit = MODIFIER_BITS[part as Modifier];
		if (bit === undefined)
			throw new Error(
				`${part} is not a modifier: Alt, Control, Meta or Shift (as in Control+a).`,
			);
		modifiers |= bit;
	}
	const named = NAMED_KEYS[last];
	if (named !== undefined) return { key: named, modifiers };
	if (last.length === 1) {
		const upper = last.toUpperCase();
		const code = /[a-z]/iu.test(last)
			? `Key${upper}`
			: /\d/u.test(last)
				? `Digit${last}`
				: "";
		return {
			key: {
				key: last,
				code,
				// A letter's or a digit's code is its virtual key; punctuation's
				// char code is another key's (46, ".", is Delete), so none: the
				// text is what is typed.
				keyCode: code === "" ? 0 : upper.charCodeAt(0),
				text: last,
			},
			modifiers,
		};
	}
	if (/^F\d{1,2}$/u.test(last)) {
		return {
			key: { key: last, code: last, keyCode: 111 + Number(last.slice(1)) },
			modifiers,
		};
	}
	throw new Error(
		`${spec} is not a key: a character (a), a name (${Object.keys(NAMED_KEYS)
			.filter((one) => one !== " ")
			.join(", ")}, F1…F12), with modifiers joined by + (Control+a).`,
	);
}

// --------------------------------------------------------------- the driver

interface TabLog {
	readonly console: string[];
	readonly network: Map<
		string,
		{ method: string; url: string; status?: number }
	>;
	dialog?: { readonly type: string; readonly message: string };
	readonly client: MuxClient;
}

/**
 * One Agent's CLI driver for its Workspace's browser: its current tab (the
 * one it opened or selected last, which the person moving their tab in
 * front does not change), and per tab what the page logged and fetched, and
 * a dialog that is open.
 */
/** What a mode lets an Agent reach, said in `browser status`. */
const MODE_REACH: Readonly<Record<BrowserMode, string>> = {
	full: "every tab of yours, the full session (the person's kept sign-ins) included",
	secret: "your secret containers only; the full session is out of reach",
	off: "nothing: every verb but status and log is refused",
};

/** What each ファイル送信 means for the Agent, in `browser status` (`BROWSER_FILE_SENDING`). */
const SENDING_REACH: Readonly<Record<BrowserFileSending, string>> = {
	ask: "the person approves each one, or chooses another",
	agent: "sent as you name them, from inside the workspace's folder only",
};

/** A download as an Agent is told it: where it was saved, or why not. */
function downloadLine(one: BrowserDownload): string {
	switch (one.state) {
		case "completed":
			return `- saved: ${one.path} (${String(one.received)} bytes)`;
		case "progressing":
			return `- downloading: ${one.path} (${String(one.received)}${one.total > 0 ? ` of ${String(one.total)}` : ""} bytes) — 'browser downloads' says when it ends`;
		case "cancelled":
			return `- failed: ${one.url} — ${one.failure ?? "cancelled (in the browser's download list, by the person, or by the page)"}; nothing was saved`;
		case "interrupted":
			return `- failed: ${one.url} — interrupted (the connection or the disk stopped it); ${one.path} is not complete`;
	}
}

/** Why the tab's page crashed, while it shows nothing; else nothing. */
function crashOf(tab: BrowserTab): string | undefined {
	return tab.problem?.kind === "crashed" ? tab.problem.reason : undefined;
}

/** What an Agent is told of a verb on a tab whose page crashed. */
function crashedRefusal(reason: string): Error {
	return new Error(
		`the page in this tab crashed (${reason}) and shows nothing: 'reload' brings it back.`,
	);
}

export class BrowserDriver {
	private readonly browser: WorkspaceBrowser;
	private readonly logs = new Map<number, TabLog>();
	private current: number | undefined;
	private readonly gate: () => string | undefined;
	/** What the Agents of its Workspace may do with the browser: `status` says it. */
	private readonly mode: () => BrowserMode;
	private readonly unsubscribe: () => void;
	/** Whether files go to pages as the person approves each time, or as the Agent says: `status` says it. */
	private readonly fileSending: () => BrowserFileSending;
	/** Withdraws this Agent's `ask` waiting on the person; undefined: none. */
	private asking: (() => void) | undefined;
	/** The downloads whose end this Agent was told: each is said once ended. */
	private readonly toldDownloads = new Set<number>();

	constructor(
		browser: WorkspaceBrowser,
		gate: () => string | undefined,
		mode: () => BrowserMode,
		fileSending: () => BrowserFileSending,
	) {
		this.browser = browser;
		this.gate = gate;
		this.mode = mode;
		this.fileSending = fileSending;
		this.unsubscribe = browser.onTabClosed((tab) => {
			this.logs.get(tab.id)?.client.close();
			this.logs.delete(tab.id);
			if (this.current === tab.id) this.current = undefined;
		});
	}

	/** The tab this Agent acts on, when it has one. */
	currentTab(): number | undefined {
		return this.current;
	}

	dispose(): void {
		// The Agent went: what it asked of the person goes with it.
		this.asking?.();
		this.unsubscribe();
		for (const log of this.logs.values()) log.client.close();
		this.logs.clear();
	}

	/** The client for a tab: made once, with the page's console and requests followed. */
	private async log(tab: BrowserTab): Promise<TabLog> {
		const known = this.logs.get(tab.id);
		if (known !== undefined) return known;
		const log: TabLog = {
			console: [],
			network: new Map(),
			client: tab.mux.open(
				(method, params) => {
					const entry = this.logs.get(tab.id);
					if (entry === undefined) return;
					if (method === "Runtime.consoleAPICalled") {
						const args =
							(params["args"] as
								| { value?: unknown; description?: string }[]
								| undefined) ?? [];
						entry.console.push(
							`[${String(params["type"])}] ${args.map((arg) => (arg.value !== undefined ? String(arg.value) : (arg.description ?? ""))).join(" ")}`,
						);
					} else if (method === "Runtime.exceptionThrown") {
						const details = params["exceptionDetails"] as
							| { text?: string; exception?: { description?: string } }
							| undefined;
						entry.console.push(
							`[error] ${details?.exception?.description ?? details?.text ?? "exception"}`,
						);
					} else if (method === "Network.requestWillBeSent") {
						const request = params["request"] as {
							method: string;
							url: string;
						};
						entry.network.set(String(params["requestId"]), {
							method: request.method,
							url: request.url,
						});
					} else if (method === "Network.responseReceived") {
						const one = entry.network.get(String(params["requestId"]));
						const response = params["response"] as { status: number };
						if (one !== undefined) one.status = response.status;
					} else if (method === "Page.javascriptDialogOpening") {
						entry.dialog = {
							type: String(params["type"]),
							message: String(params["message"]),
						};
					} else if (method === "Page.javascriptDialogClosed") {
						entry.dialog = undefined;
					} else if (method === "Page.frameNavigated") {
						const frame = params["frame"] as { parentId?: string };
						if (frame.parentId === undefined) {
							entry.console.length = 0;
							entry.network.clear();
						}
					}
					if (entry.console.length > 500) entry.console.splice(0, 100);
					if (entry.network.size > 500) {
						const first = entry.network.keys().next().value;
						if (first !== undefined) entry.network.delete(first);
					}
				},
				{ gate: this.gate },
			),
		};
		this.logs.set(tab.id, log);
		await Promise.all([
			log.client.send("Runtime.enable"),
			log.client.send("Network.enable"),
			log.client.send("Page.enable"),
			// A page that asks whether it has the focus is told it has: a
			// driven tab is rarely the window's focused one.
			log.client.send("Emulation.setFocusEmulationEnabled", { enabled: true }),
		]);
		return log;
	}

	/**
	 * A tab made ready to drive — its page's domains on, its console and
	 * requests followed — and made this Agent's current one. For a script
	 * (`script.ts`), which acts on the tabs it names.
	 */
	async prepare(tab: BrowserTab, current: boolean): Promise<void> {
		await this.log(tab);
		if (current) this.current = tab.id;
	}

	/** The tab a verb acts on: `--tab N` (by its index), or the Agent's own. */
	target(index: number | undefined): BrowserTab {
		const tabs = this.browser.tabs();
		if (index !== undefined) {
			const tab = tabs[index];
			if (tab === undefined)
				throw new Error(
					`there is no tab ${String(index)}: 'devhub --tell browser tabs' lists them (index from 0).`,
				);
			return tab;
		}
		const own = tabs.find((tab) => tab.id === this.current);
		if (own === undefined && this.current !== undefined) {
			// Its page closed (a popup closes itself once it is done), or the
			// person closed it: said, never a command on another tab instead.
			this.current = undefined;
			throw new Error(
				"the tab you were on has closed (a popup closes itself once it is done): 'devhub --tell browser tabs' lists the open ones; --tab N acts on one.",
			);
		}
		const tab = own ?? this.browser.activeTab();
		if (tab === undefined)
			throw new Error(
				"the workspace's browser has no tab open: 'devhub --tell browser navigate <url>' opens one, or 'tabs new'.",
			);
		this.current = tab.id;
		return tab;
	}

	/** Run one verb for an Agent. */
	async run(
		command: BrowserCommand,
		caller: DriverCaller,
	): Promise<DriverAnswer> {
		const control = this.browser.control;
		const record = (
			outcome: "ok" | "refused" | "failed",
			tab: BrowserTab | undefined,
			detail?: string,
		): void => {
			this.browser.audit.record({
				agentId: caller.agentId,
				road: "cli",
				...(tab === undefined
					? {}
					: { tab: tab.id, url: tab.contents.getURL() }),
				action: command.verb,
				...auditTarget(command),
				...(command.verb === "type" ? { textLength: command.text.length } : {}),
				...(command.verb === "fill-form"
					? {
							textLength: command.fields.reduce(
								(sum, one) => sum + one.value.length,
								0,
							),
						}
					: {}),
				...(detail === undefined ? {} : { detail }),
				outcome,
			});
		};
		// Watching needs no turn: the Agent may read while the person types.
		const passive =
			command.verb === "status" ||
			command.verb === "log" ||
			command.verb === "cdp-endpoint" ||
			command.verb === "console-messages" ||
			command.verb === "network-requests" ||
			command.verb === "downloads" ||
			(command.verb === "tabs" && command.action === "list") ||
			(command.verb === "wait-for" && command.handedBack);
		let tab: BrowserTab | undefined;
		try {
			const run = async (): Promise<DriverAnswer> => {
				const before = new Set(this.browser.tabs().map((one) => one.id));
				const answer = await this.dispatch(command, caller, (acted) => {
					tab = acted;
					this.browser.touch(acted, caller.agentId);
				});
				const opened = this.opened(before);
				return opened === undefined
					? answer
					: { ...answer, message: `${answer.message}\n\n${opened}` };
			};
			const answer =
				command.verb === "ask"
					? await this.ask(command.text, caller.agentId, caller.gone)
					: command.verb === "run"
						? await control.act(describe(command), () =>
								runBrowserScript(this, this.browser, command, caller),
							)
						: passive
							? await run()
							: await control.act(describe(command), run);
			record("ok", tab);
			return answer;
		} catch (failure) {
			const why = failure instanceof Error ? failure.message : String(failure);
			record(
				failure instanceof NotTheAgentsTurn ? "refused" : "failed",
				tab,
				why,
			);
			throw failure;
		}
	}

	/**
	 * `browser ask`, whose request lives exactly as long as the asking
	 * command waits on it: the command going away (`gone`: interrupted,
	 * killed, its connection closed) or this Agent's driver going (the
	 * Agent closed, `dispose`) withdraws it — the pane drops the question,
	 * and an orchestrator's `browser_handover` on it closes.
	 */
	private async ask(
		text: string,
		agentId: string,
		gone: AbortSignal | undefined,
	): Promise<DriverAnswer> {
		const control = this.browser.control;
		if (gone?.aborted === true)
			throw new NotTheAgentsTurn(
				"the asking command went away before it asked.",
			);
		const asked = control.ask(text, agentId);
		const withdraw = () => {
			control.withdrawAsk(agentId);
		};
		gone?.addEventListener("abort", withdraw, { once: true });
		this.asking = withdraw;
		let answer: AskAnswer;
		try {
			answer = await asked;
		} finally {
			gone?.removeEventListener("abort", withdraw);
			if (this.asking === withdraw) this.asking = undefined;
		}
		const tab = this.browser.activeTab();
		switch (answer.kind) {
			case "handed-back":
				return {
					message: `### Result\nThe person handed the browser back.${tab === undefined ? "" : `\n\n${pageState(tab)}`}`,
					data: {
						answer: "handed-back",
						...(tab === undefined
							? {}
							: { url: tab.contents.getURL(), title: tab.contents.getTitle() }),
					},
				};
			case "declined":
				throw new NotTheAgentsTurn(
					`the person could not: ${answer.words.length === 0 ? "(no words)" : answer.words}`,
				);
			case "switched-off":
				throw new NotTheAgentsTurn(
					"the person switched this workspace's browser off for agents while you waited.",
				);
			case "withdrawn":
				throw new NotTheAgentsTurn(
					"your request to the person was withdrawn: you stopped waiting for it.",
				);
		}
	}

	private async dispatch(
		command: BrowserCommand,
		caller: DriverCaller,
		acting: (tab: BrowserTab) => void,
	): Promise<DriverAnswer> {
		switch (command.verb) {
			case "tabs":
				return this.tabs(command, acting);
			case "status":
				return this.status();
			case "log":
				return this.auditLog(caller.agentId);
			case "downloads":
				return this.downloadsAnswer(caller);
			case "cdp-endpoint":
			case "ask":
			case "run":
				throw new Error(`${command.verb} is answered by the browser host`);
			case "resize":
				throw new Error(
					"the browser's size is the person's pane: DevHub does not resize it for an agent. To see a page at another width, evaluate it with the width in mind, or ask the person.",
				);
			case "navigate":
				if (this.browser.tabs().length === 0 && command.tab === undefined) {
					return this.newTab(command.url, false, false, acting);
				}
				break;
			default:
				break;
		}
		const tab = this.target(command.tab);
		acting(tab);
		if (tab.problem?.kind === "crashed") {
			// No renderer to send a command to: one would wait for ever.
			// Said, with the one verb that brings it back.
			const reason = tab.problem.reason;
			if (command.verb !== "reload") throw crashedRefusal(reason);
			tab.contents.reload();
			return {
				message: `### Result\nReloading the tab's page, which had crashed (${reason}). Take a new snapshot once it has loaded ('wait-for').`,
				data: { reloaded: true, crashed: reason },
			};
		}
		const { client, dialog } = await this.log(tab).then((log) => ({
			client: log.client,
			dialog: log.dialog,
		}));
		switch (command.verb) {
			case "navigate": {
				if (!agentNavigable(command.url))
					throw new Error(notNavigableMessage(command.url));
				const result = (await client.send("Page.navigate", {
					url: command.url,
				})) as {
					errorText?: string;
				};
				if (result.errorText !== undefined && result.errorText.length > 0)
					throw new Error(
						`the navigation to ${command.url} failed: ${result.errorText}`,
					);
				return this.answer(
					tab,
					`Navigated to ${command.url}.${tab.contents.isLoading() ? " It is still loading: 'wait-for --load' waits until it has loaded (before a screenshot, say)." : ""}`,
					{ url: command.url },
				);
			}
			case "navigate-back":
			case "navigate-forward":
			case "reload": {
				const history = tab.contents.navigationHistory;
				if (command.verb === "navigate-back") {
					if (!history.canGoBack())
						throw new Error("there is nothing to go back to.");
					history.goBack();
				} else if (command.verb === "navigate-forward") {
					if (!history.canGoForward())
						throw new Error("there is nothing to go forward to.");
					history.goForward();
				} else tab.contents.reload();
				return this.answer(
					tab,
					`${command.verb === "reload" ? "Reloaded" : "Went " + (command.verb === "navigate-back" ? "back" : "forward")}.`,
					{},
				);
			}
			case "snapshot":
				return this.answer(tab, undefined, {});
			case "click": {
				const node = await this.node(client, command.ref);
				const point = await this.center(client, node);
				const modifiers = command.modifiers.reduce(
					(bits, one) => bits | MODIFIER_BITS[one],
					0,
				);
				await client.send("Input.dispatchMouseEvent", {
					type: "mouseMoved",
					x: point.x,
					y: point.y,
					modifiers,
				});
				for (const clicks of command.double ? [1, 2] : [1]) {
					for (const type of ["mousePressed", "mouseReleased"]) {
						await client.send("Input.dispatchMouseEvent", {
							type,
							x: point.x,
							y: point.y,
							button: command.button,
							clickCount: clicks,
							modifiers,
						});
					}
				}
				return this.answer(
					tab,
					`Clicked ${command.element ?? command.ref}${command.double ? " twice" : ""}.`,
					{ ref: command.ref },
				);
			}
			case "hover": {
				const point = await this.center(
					client,
					await this.node(client, command.ref),
				);
				await client.send("Input.dispatchMouseEvent", {
					type: "mouseMoved",
					x: point.x,
					y: point.y,
				});
				return this.answer(
					tab,
					`Hovered over ${command.element ?? command.ref}.`,
					{ ref: command.ref },
				);
			}
			case "drag": {
				const from = await this.center(
					client,
					await this.node(client, command.startRef),
				);
				const to = await this.center(
					client,
					await this.node(client, command.endRef),
				);
				await client.send("Input.dispatchMouseEvent", {
					type: "mouseMoved",
					x: from.x,
					y: from.y,
				});
				await client.send("Input.dispatchMouseEvent", {
					type: "mousePressed",
					x: from.x,
					y: from.y,
					button: "left",
					clickCount: 1,
				});
				await client.send("Input.dispatchMouseEvent", {
					type: "mouseMoved",
					x: to.x,
					y: to.y,
					button: "left",
				});
				await client.send("Input.dispatchMouseEvent", {
					type: "mouseReleased",
					x: to.x,
					y: to.y,
					button: "left",
					clickCount: 1,
				});
				return this.answer(
					tab,
					`Dragged ${command.startElement ?? command.startRef} to ${command.endElement ?? command.endRef}.`,
					{},
				);
			}
			case "type": {
				const node = await this.node(client, command.ref);
				await client.send("DOM.focus", { backendNodeId: node });
				if (command.slowly) {
					for (const char of command.text)
						await this.press(client, char === "\n" ? "Enter" : char);
				} else {
					// Playwright's `fill`: what the field held is replaced.
					await this.call(
						client,
						node,
						"function(){ if (typeof this.select === 'function') this.select(); else if (this.isContentEditable) { const r = document.createRange(); r.selectNodeContents(this); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } }",
					);
					if (command.text.length === 0) await this.press(client, "Delete");
					else await client.send("Input.insertText", { text: command.text });
				}
				if (command.submit) await this.press(client, "Enter");
				return this.answer(
					tab,
					`Typed ${String(command.text.length)} characters into ${command.element ?? command.ref}${command.submit ? " and pressed Enter" : ""}.`,
					{ ref: command.ref, length: command.text.length },
				);
			}
			case "press-key":
				await this.press(client, command.key);
				return this.answer(tab, `Pressed ${command.key}.`, {
					key: command.key,
				});
			case "select-option": {
				const node = await this.node(client, command.ref);
				const missing = await this.call(
					client,
					node,
					"function(wanted){ if (!(this instanceof HTMLSelectElement)) return 'it is not a select (a combobox Playwright can choose in)'; const options = [...this.options]; const found = wanted.map(w => options.find(o => o.value === w || o.label === w || o.text.trim() === w)); const lost = wanted.filter((w, i) => !found[i]); if (lost.length) return 'it has no option ' + lost.map(w => JSON.stringify(w)).join(', ') + '; it has ' + options.map(o => JSON.stringify(o.label)).join(', '); for (const o of options) o.selected = found.includes(o); this.dispatchEvent(new Event('input', {bubbles: true})); this.dispatchEvent(new Event('change', {bubbles: true})); return ''; }",
					[command.values],
				);
				if (typeof missing === "string" && missing.length > 0)
					throw new Error(`${command.element ?? command.ref}: ${missing}`);
				return this.answer(
					tab,
					`Selected ${command.values.map((one) => JSON.stringify(one)).join(", ")} in ${command.element ?? command.ref}.`,
					{},
				);
			}
			case "fill-form": {
				for (const field of command.fields) {
					const node = await this.node(client, field.ref);
					if (field.type === "textbox" || field.type === "slider") {
						await client.send("DOM.focus", { backendNodeId: node });
						await this.call(
							client,
							node,
							"function(){ if (typeof this.select === 'function') this.select(); }",
						);
						if (field.value.length === 0) await this.press(client, "Delete");
						else await client.send("Input.insertText", { text: field.value });
					} else if (field.type === "combobox") {
						await this.call(
							client,
							node,
							"function(v){ const o = [...this.options].find(o => o.value === v || o.label === v); if (o) { this.value = o.value; this.dispatchEvent(new Event('input', {bubbles: true})); this.dispatchEvent(new Event('change', {bubbles: true})); } }",
							[field.value],
						);
					} else {
						const want = field.value === "true";
						const now = await this.call(
							client,
							node,
							"function(){ return this.checked === true; }",
						);
						if (now !== want) {
							const point = await this.center(client, node);
							for (const type of ["mousePressed", "mouseReleased"]) {
								await client.send("Input.dispatchMouseEvent", {
									type,
									x: point.x,
									y: point.y,
									button: "left",
									clickCount: 1,
								});
							}
						}
					}
				}
				return this.answer(
					tab,
					`Filled ${String(command.fields.length)} field(s): ${command.fields.map((one) => one.name).join(", ")}.`,
					{},
				);
			}
			case "wait-for": {
				if (command.handedBack) {
					await this.browser.control.handedBack();
					return {
						message: "### Result\nYou have the browser.",
						data: { holder: "agent" },
					};
				}
				if (command.time !== undefined) {
					await new Promise((done) => setTimeout(done, command.time! * 1000));
				}
				const deadline = Date.now() + 30_000;
				for (;;) {
					// A page that crashed while this waited is said as one,
					// not waited on: a command to it would never answer.
					const crashed = crashOf(tab);
					if (crashed !== undefined) throw crashedRefusal(crashed);
					const loaded = !command.load || !tab.contents.isLoading();
					const body = (await this.evaluateText(client)) ?? "";
					const appeared =
						command.text === undefined || body.includes(command.text);
					const gone =
						command.textGone === undefined || !body.includes(command.textGone);
					if (loaded && appeared && gone) break;
					if (Date.now() >= deadline)
						throw new Error(
							`after 30 s ${!loaded ? "the page is still loading" : command.text !== undefined && !appeared ? `${JSON.stringify(command.text)} is still not on the page` : `${JSON.stringify(command.textGone)} is still on the page`}.`,
						);
					await new Promise((done) => setTimeout(done, 100));
				}
				return this.answer(
					tab,
					command.text !== undefined
						? `${JSON.stringify(command.text)} is on the page.`
						: command.textGone !== undefined
							? `${JSON.stringify(command.textGone)} is gone.`
							: command.load
								? "The page has loaded."
								: `Waited ${String(command.time ?? 0)} s.`,
					{},
				);
			}
			case "take-screenshot":
				return this.screenshot(tab, client, command, caller);
			case "evaluate": {
				const result =
					command.ref === undefined
						? ((await client.send("Runtime.evaluate", {
								expression: `(${command.function})()`,
								returnByValue: true,
								awaitPromise: true,
							})) as EvaluateResult)
						: ((await client.send("Runtime.callFunctionOn", {
								objectId: await this.objectId(
									client,
									await this.node(client, command.ref),
								),
								functionDeclaration: `function(){ return (${command.function})(this); }`,
								returnByValue: true,
								awaitPromise: true,
							})) as EvaluateResult);
				if (result.exceptionDetails !== undefined)
					throw new Error(
						`the function threw: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "an exception"}`,
					);
				const value = result.result.value;
				return {
					message: `### Result\n${value === undefined ? "undefined" : JSON.stringify(value, null, 2)}`,
					data: { result: value ?? null },
				};
			}
			case "console-messages": {
				const log = this.logs.get(tab.id);
				return {
					message: `### Result\n${log === undefined || log.console.length === 0 ? "(no console messages)" : log.console.join("\n")}`,
					data: { messages: log?.console ?? [] },
				};
			}
			case "network-requests": {
				const requests = [...(this.logs.get(tab.id)?.network.values() ?? [])];
				return {
					message: `### Result\n${requests.length === 0 ? "(no requests)" : requests.map((one) => `[${one.method}] ${one.url}${one.status === undefined ? "" : ` => [${String(one.status)}]`}`).join("\n")}`,
					data: { requests },
				};
			}
			case "handle-dialog": {
				if (dialog === undefined)
					throw new Error("no dialog is open in this tab.");
				await client.send("Page.handleJavaScriptDialog", {
					accept: command.accept,
					...(command.promptText === undefined
						? {}
						: { promptText: command.promptText }),
				});
				return this.answer(
					tab,
					`${command.accept ? "Accepted" : "Dismissed"} the ${dialog.type} ${JSON.stringify(dialog.message)}.`,
					{},
				);
			}
			case "file-upload": {
				if (!caller.local)
					throw new Error(
						"file-upload sends files of this Mac, and you run on a host: copy them here first, or ask the person.",
					);
				// A ref still in the page, else the chooser the page holds.
				const node =
					command.ref === undefined
						? undefined
						: await this.node(client, command.ref);
				const files = await this.browser.sendFiles(tab, {
					paths: command.paths.map((one) =>
						isAbsolute(one) ? one : resolve(caller.cwd, one),
					),
					...(node === undefined ? {} : { node: { backendNodeId: node } }),
					...(caller.gone === undefined ? {} : { gone: caller.gone }),
				});
				return this.answer(
					tab,
					`Sent ${String(files.length)} file(s) to ${command.ref ?? "the page's file chooser"}: ${files.join(", ")}.`,
					{ files },
				);
			}
			case "close":
				this.browser.closeTab(tab.id);
				return this.tabsAnswer(
					`Closed tab ${String(this.browser.tabs().length)}.`,
				);
		}
		throw new Error("not a browser verb");
	}

	private async tabs(
		command: Extract<BrowserCommand, { verb: "tabs" }>,
		acting: (tab: BrowserTab) => void,
	): Promise<DriverAnswer> {
		switch (command.action) {
			case "list":
				return this.tabsAnswer();
			case "new":
				return this.newTab(
					command.url ?? "about:blank",
					command.incognito,
					command.background,
					acting,
					command.container,
				);
			case "select": {
				const tab = this.target(command.index ?? command.tab);
				this.current = tab.id;
				this.browser.activate(tab.id);
				acting(tab);
				return this.tabsAnswer(
					`Selected tab ${String(this.browser.tabs().indexOf(tab))}.`,
				);
			}
			case "close": {
				const tab = this.target(command.index ?? command.tab);
				if (tab.id === this.current) this.current = undefined;
				this.browser.closeTab(tab.id);
				return this.tabsAnswer("Closed the tab.");
			}
		}
	}

	private async newTab(
		url: string,
		incognito: boolean,
		background: boolean,
		acting: (tab: BrowserTab) => void,
		container?: string,
	): Promise<DriverAnswer> {
		if (!agentNavigable(url)) throw new Error(notNavigableMessage(url));
		const shut = this.gate();
		if (shut !== undefined) throw new NotTheAgentsTurn(shut);
		const tab = await this.browser.openTab(url, {
			activate: !background,
			incognito,
			...(container === undefined ? {} : { named: container }),
		});
		this.current = tab.id;
		acting(tab);
		return this.answer(
			tab,
			`Opened ${tab.incognito ? `a tab in ${containerWords(tab)}` : "a tab"} (${String(this.browser.tabs().indexOf(tab))}) at ${url}.`,
			{
				incognito: tab.incognito,
				container: tab.containerName ?? (tab.incognito ? "" : "full"),
			},
		);
	}

	private tabsAnswer(lead?: string): DriverAnswer {
		const active = this.browser.activeTab();
		const tabs = this.browser.tabs().map((tab, index) => ({
			index,
			title: tab.contents.getTitle(),
			url: tab.contents.getURL(),
			current: tab.id === this.current,
			inFront: tab === active,
			incognito: tab.incognito,
			container: tab.container,
			...(tab.containerName === undefined
				? {}
				: { containerName: tab.containerName }),
			...(tab.folder === undefined ? {} : { folder: tab.folder }),
			...this.openedBy(tab),
		}));
		return {
			message: `### Result\n${lead === undefined ? "" : `${lead}\n`}### Open tabs\n${
				tabs.length === 0
					? "(none)"
					: tabs
							.map(
								(one) =>
									`- ${String(one.index)}:${one.current ? " (current)" : ""}${one.inFront ? " (in front)" : ""}${one.incognito ? ` (${containerWords(one)})` : ""}${openedWords(one)} [${one.title}] (${one.url})`,
							)
							.join("\n")
			}`,
			data: { tabs },
		};
	}

	/**
	 * Who opened a page: a popup with features (a window of its own, which
	 * keeps its opener, `webviews.ts` rule f) and the tab of its opener, by
	 * index; a tab a page opened, by its opener's index.
	 */
	private openedBy(tab: BrowserTab): {
		readonly popup?: true;
		readonly opener?: number;
	} {
		const tabs = this.browser.tabs();
		const opener =
			tab.openerId === undefined
				? -1
				: tabs.findIndex((one) => one.id === tab.openerId);
		return {
			...(tab.popupWindow === undefined ? {} : { popup: true as const }),
			...(opener < 0 ? {} : { opener }),
		};
	}

	/** The pages that opened while a verb ran (a popup, a link's new tab), said after its answer. */
	private opened(before: ReadonlySet<number>): string | undefined {
		const tabs = this.browser.tabs();
		const lines = tabs.flatMap((tab, index) =>
			before.has(tab.id) || tab.openerId === undefined
				? []
				: [
						`- ${String(index)}:${openedWords(this.openedBy(tab))} [${tab.contents.getTitle()}] (${tab.contents.getURL()}) — --tab ${String(index)} acts on it`,
					],
		);
		return lines.length === 0 ? undefined : `### Opened\n${lines.join("\n")}`;
	}

	private async status(): Promise<DriverAnswer> {
		const state = this.browser.control.state();
		const tab = this.browser.activeTab();
		const mode = this.mode();
		const sending = this.fileSending();
		const holder = state.off
			? "switched off for agents"
			: state.holder === "person"
				? state.ask === undefined
					? "the person has it (they took over)"
					: `the person has it: you asked ${JSON.stringify(state.ask.text)}`
				: "yours";
		return {
			message: `### Result\nThe workspace's browser: ${holder}; its mode for agents is ${browserModeLabel(mode)} (${MODE_REACH[mode]}); files you send to a page: ${fileSendingLabel(sending)} (${SENDING_REACH[sending]}). ${String(this.browser.tabs().length)} tab(s)${tab === undefined ? "" : `; in front: [${tab.contents.getTitle()}] (${tab.contents.getURL()})`}; ${String(state.connections)} CDP connection(s).`,
			data: {
				mode,
				fileSending: sending,
				holder: state.off ? "off" : state.holder,
				...(state.ask === undefined ? {} : { ask: state.ask.text }),
				tabs: this.browser.tabs().length,
				connections: state.connections,
			},
		};
	}

	/**
	 * `browser downloads`: the downloads of agents' acts in this
	 * Workspace's browser (the person's own are not listed), oldest
	 * first — saved where, or why not.
	 */
	private downloadsAnswer(caller: DriverCaller): DriverAnswer {
		const all = this.browser.downloads();
		for (const one of all)
			if (one.state !== "progressing") this.toldDownloads.add(one.id);
		const where = caller.local
			? ""
			: "\nThese files are on the person's Mac, not on your host: ask the person for one you need.";
		return {
			message: `### Result\n${
				all.length === 0
					? "No download of an agent's in this workspace's browser."
					: all.map(downloadLine).join("\n")
			}${all.length === 0 ? "" : where}`,
			data: {
				downloads: all.map((one) => ({
					path: one.path,
					url: one.url,
					state: one.state,
					received: one.received,
					total: one.total,
					...(one.failure === undefined ? {} : { failure: one.failure }),
				})),
			},
		};
	}

	/**
	 * The downloads this Agent has not been told the end of: each in
	 * progress, and each that ended since it was last told (then told).
	 */
	private downloadNews(): readonly BrowserDownload[] {
		const news = this.browser
			.downloads()
			.filter((one) => !this.toldDownloads.has(one.id));
		for (const one of news)
			if (one.state !== "progressing") this.toldDownloads.add(one.id);
		return news;
	}

	private auditLog(agentId: string): DriverAnswer {
		const lines = this.browser.audit.lines(agentId);
		return {
			message: `### Result\n${
				lines.length === 0
					? "Nothing in your browser log yet."
					: lines
							.map(
								(one) =>
									`${new Date(one.at).toISOString()} ${one.road} ${one.action}${one.count === undefined ? "" : ` ×${String(one.count)}`}${one.target === undefined ? "" : ` ${one.target}`}${one.textLength === undefined ? "" : ` (${String(one.textLength)} characters)`} ${one.outcome}${one.detail === undefined ? "" : `: ${one.detail}`}`,
							)
							.join("\n")
			}`,
			data: { log: lines },
		};
	}

	/** The verb's result, then the page as it is now: Playwright MCP's answer. */
	private async answer(
		tab: BrowserTab,
		result: string | undefined,
		data: Record<string, unknown>,
	): Promise<DriverAnswer> {
		const log = await this.log(tab);
		const snapshot = await this.snapshot(log.client).catch(
			(failure: unknown) =>
				`(no snapshot: ${failure instanceof Error ? failure.message : String(failure)})`,
		);
		const dialog = log.dialog;
		const chooser = this.browser.fileChooser(tab);
		const modal = [
			...(dialog === undefined
				? []
				: [
						`- [${dialog.type} dialog]: ${JSON.stringify(dialog.message)} — 'devhub --tell browser handle-dialog --accept' (or --dismiss)`,
					]),
			...(chooser === undefined
				? []
				: [
						`- [File chooser]: the page asks for ${chooser.multiple ? "files" : "a file"}, and no dialog is shown — 'devhub --tell browser file-upload --path F' sends ${chooser.multiple ? "them (--path once per file)" : "it"}, ${this.fileSending() === "ask" ? "once the person approves" : "from inside the workspace's folder"}`,
					]),
		];
		const news = this.downloadNews();
		return {
			message: [
				...(result === undefined ? [] : [`### Result\n${result}`]),
				pageState(tab, snapshot),
				...(modal.length === 0 ? [] : [`### Modal state\n${modal.join("\n")}`]),
				...(news.length === 0
					? []
					: [`### Downloads\n${news.map(downloadLine).join("\n")}`]),
			].join("\n\n"),
			data: {
				...data,
				...(chooser === undefined
					? {}
					: { fileChooser: { multiple: chooser.multiple } }),
				tab: this.browser.tabs().indexOf(tab),
				url: tab.contents.getURL(),
				title: tab.contents.getTitle(),
				snapshot,
			},
		};
	}

	/** The page's aria snapshot, Playwright MCP's format (also the script's `page.ariaSnapshot`). */
	async snapshot(client: MuxClient): Promise<string> {
		const { nodes } = (await client.send("Accessibility.getFullAXTree")) as {
			nodes: AxNode[];
		};
		const links = new Map<number, string>();
		const linkIds = nodes
			.filter(
				(node) =>
					node.role?.value === "link" && node.backendDOMNodeId !== undefined,
			)
			.map((node) => node.backendDOMNodeId!);
		for (const id of linkIds.slice(0, 200)) {
			const href = await this.call(
				client,
				id,
				"function(){ return this.getAttribute && this.getAttribute('href'); }",
			).catch(() => undefined);
			if (typeof href === "string") links.set(id, href);
		}
		return formatSnapshot(nodes, links);
	}

	/** A ref's node, still in the page: in the document the tab shows now. */
	private async node(client: MuxClient, ref: string): Promise<number> {
		const node = refNode(ref);
		const gone = new Error(
			`${ref} is not in the page any more: take a new snapshot ('devhub --tell browser snapshot') and use a ref from it.`,
		);
		let connected: unknown;
		try {
			connected = await this.call(
				client,
				node,
				"function(){ return this.isConnected === true && this.ownerDocument === document; }",
			);
		} catch {
			throw gone;
		}
		if (connected !== true) throw gone;
		return node;
	}

	private async objectId(client: MuxClient, node: number): Promise<string> {
		const { object } = (await client.send("DOM.resolveNode", {
			backendNodeId: node,
		})) as {
			object: { objectId: string };
		};
		return object.objectId;
	}

	private async call(
		client: MuxClient,
		node: number,
		functionDeclaration: string,
		args: readonly unknown[] = [],
	): Promise<unknown> {
		const { result } = (await client.send("Runtime.callFunctionOn", {
			objectId: await this.objectId(client, node),
			functionDeclaration,
			arguments: args.map((value) => ({ value })),
			returnByValue: true,
		})) as EvaluateResult;
		return result.value;
	}

	/** Where to press an element: its box's centre, scrolled into view first. */
	async center(
		client: MuxClient,
		node: number,
	): Promise<{ x: number; y: number }> {
		await client
			.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node })
			.catch(() => undefined);
		const { quads } = (await client
			.send("DOM.getContentQuads", { backendNodeId: node })
			.catch(() => ({ quads: [] }))) as {
			quads: number[][];
		};
		const quad = quads[0];
		if (quad === undefined || quad.length < 8)
			throw new Error("that element is not drawn: it has no box to press.");
		return {
			x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4,
			y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4,
		};
	}

	/** One key, as Playwright names it, pressed and released. */
	async press(client: MuxClient, spec: string): Promise<void> {
		const { key, modifiers } = parseKey(spec);
		const text = modifiers & ~MODIFIER_BITS.Shift ? undefined : key.text;
		await client.send("Input.dispatchKeyEvent", {
			type: text === undefined ? "rawKeyDown" : "keyDown",
			key: key.key,
			code: key.code,
			windowsVirtualKeyCode: key.keyCode,
			modifiers,
			...(text === undefined ? {} : { text }),
		});
		await client.send("Input.dispatchKeyEvent", {
			type: "keyUp",
			key: key.key,
			code: key.code,
			windowsVirtualKeyCode: key.keyCode,
			modifiers,
		});
	}

	/**
	 * The page's text, or `undefined` while it has none: between a
	 * navigation's start and its document's first script context, Chromium
	 * answers that it has no context to evaluate in (measured on a tab's
	 * first page, sent while its element's own empty page gives way to it).
	 */
	private async evaluateText(client: MuxClient): Promise<string | undefined> {
		let answer: EvaluateResult;
		try {
			answer = (await client.send("Runtime.evaluate", {
				expression: "document.body ? document.body.innerText : ''",
				returnByValue: true,
			})) as EvaluateResult;
		} catch (error) {
			if (
				error instanceof Error &&
				error.message === "Cannot find default execution context"
			)
				return undefined;
			throw error;
		}
		const { result } = answer;
		return typeof result.value === "string" ? result.value : undefined;
	}

	private async screenshot(
		tab: BrowserTab,
		client: MuxClient,
		command: Extract<BrowserCommand, { verb: "take-screenshot" }>,
		caller: DriverCaller,
	): Promise<DriverAnswer> {
		let clip: Record<string, number> | undefined;
		if (command.ref !== undefined) {
			const node = await this.node(client, command.ref);
			await client
				.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node })
				.catch(() => undefined);
			const { model } = (await client.send("DOM.getBoxModel", {
				backendNodeId: node,
			})) as {
				model: { border: number[] };
			};
			const xs = [
				model.border[0]!,
				model.border[2]!,
				model.border[4]!,
				model.border[6]!,
			];
			const ys = [
				model.border[1]!,
				model.border[3]!,
				model.border[5]!,
				model.border[7]!,
			];
			clip = {
				x: Math.min(...xs),
				y: Math.min(...ys),
				width: Math.max(...xs) - Math.min(...xs),
				height: Math.max(...ys) - Math.min(...ys),
				scale: 1,
			};
		}
		const { data } = (await client.send("Page.captureScreenshot", {
			format: command.type,
			...(command.type === "jpeg" ? { quality: 90 } : {}),
			...(command.fullPage ? { captureBeyondViewport: true } : {}),
			...(clip === undefined ? {} : { clip }),
		})) as { data: string };
		if (!caller.local) {
			return {
				message: `### Result\nTook a screenshot of tab ${String(this.browser.tabs().indexOf(tab))}. You run on a host, so it is not written anywhere: '--json' gives its bytes (base64, in "image"), as in: devhub --tell --json browser take-screenshot | jq -r .image | base64 -d > shot.png`,
				data: { image: data, type: command.type, url: tab.contents.getURL() },
			};
		}
		const name =
			command.filename ??
			`page-${new Date().toISOString().replace(/[:.]/gu, "-")}.${command.type === "jpeg" ? "jpeg" : "png"}`;
		const path = isAbsolute(name)
			? name
			: command.filename === undefined
				? join(tmpdir(), "devhub-browser", name)
				: resolve(caller.cwd, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, Buffer.from(data, "base64"));
		return {
			message: `### Result\nTook a screenshot of ${command.element ?? command.ref ?? (command.fullPage ? "the full page" : "the viewport")} and saved it as ${path}: read that file to see it.`,
			data: { path, type: command.type, url: tab.contents.getURL() },
		};
	}
}

interface EvaluateResult {
	readonly result: { readonly value?: unknown };
	readonly exceptionDetails?: {
		readonly text?: string;
		readonly exception?: { readonly description?: string };
	};
}

/** Playwright MCP's page section. */
export function pageState(tab: BrowserTab, snapshot?: string): string {
	return [
		"### Page state",
		`- Page URL: ${tab.contents.getURL()}`,
		`- Page Title: ${tab.contents.getTitle()}`,
		...(snapshot === undefined
			? []
			: ["- Page Snapshot:", "```yaml", snapshot, "```"]),
	].join("\n");
}

/** How a listed page was opened, in its line: ` (popup of 0)`, ` (opened by 0)`. */
function openedWords(one: {
	readonly popup?: true;
	readonly opener?: number;
}): string {
	if (one.popup === true)
		return one.opener === undefined
			? " (popup)"
			: ` (popup of ${String(one.opener)})`;
	return one.opener === undefined ? "" : ` (opened by ${String(one.opener)})`;
}

/** What the log says a verb acted on: an element, a URL, a key. Never typed text. */
function auditTarget(command: BrowserCommand): { target?: string } {
	switch (command.verb) {
		case "navigate":
			return { target: command.url };
		case "click":
		case "hover":
		case "type":
		case "select-option":
			return { target: command.element ?? command.ref };
		case "press-key":
			return { target: command.key };
		case "tabs":
			return { target: command.action };
		case "run":
			return { target: command.filename };
		case "file-upload":
			return { target: `${String(command.paths.length)} file(s)` };
		default:
			return {};
	}
}

/** What the pane says the Agent is doing, in its words. */
export function describe(command: BrowserCommand): string {
	switch (command.verb) {
		case "navigate":
			return `opening ${command.url}`;
		case "snapshot":
			return "reading the page";
		case "click":
			return `clicking ${command.element ?? command.ref}`;
		case "type":
			return `typing into ${command.element ?? command.ref}`;
		case "fill-form":
			return "filling a form";
		case "press-key":
			return `pressing ${command.key}`;
		case "wait-for":
			return "waiting on the page";
		case "take-screenshot":
			return "taking a screenshot";
		case "evaluate":
			return "running a script in the page";
		case "run":
			return `running ${command.filename}`;
		case "file-upload":
			return "sending a file to the page";
		default:
			return command.verb;
	}
}
