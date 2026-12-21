/**
 * `devhub --tell browser run <script.js|->`: an Agent's script against a
 * Playwright-like API, run in DevHub (`docs/browser.md`, "How Agents drive it: a script").
 *
 * The script sees `page` (its current tab), `browser`, `context` and
 * `console` as globals and may `await` at the top; what it `return`s comes
 * back as the result, with what it logged. It runs in a context with no
 * Node in it, in a worker of its own (`scriptWorker.ts`).
 *
 * Every call it makes comes here and goes the CLI's way: through the tab's
 * shared debugger and its allowlist, held while the person has the browser
 * (a take-over pauses the script at its next call, and it goes on when they
 * hand back), refused once the browser is switched off for Agents — which
 * also ends the run at once — and written to the audit log, one entry for
 * the run and one for each action, typed text by its length only.
 *
 * Nothing waits that the script did not ask to: an action finds its element
 * now or fails (`locator.waitFor`, `page.waitForURL`, `waitForLoadState`
 * and `waitForTimeout` are the waits, all explicit). `page.goto` and
 * `reload` resolve at the `waitUntil` the script names — `load` unless it
 * says `domcontentloaded` or `commit` — as their own contract, as Playwright's do.
 */

import { containerWords } from "../../model/browserContainer.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { NotTheAgentsTurn } from "./control.js";
import type { MuxClient } from "./debuggerMux.js";
import { maskedData } from "../../model/redactions.js";
import {
	agentScript,
	type BrowserDriver,
	type DriverAnswer,
	type DriverCaller,
} from "./driver.js";
import { fillLogin, screenshotRefusal } from "./loginFill.js";
import { agentNavigable, notNavigableMessage } from "./policy.js";
import { API_SOURCE, WORKER_SOURCE } from "./scriptWorker.js";
import { pageOf, type BrowserTab, type WorkspaceBrowser } from "./types.js";

/** One of a tab's debugger events, as a script's waits hear it. */
type PageListener = (
	method: string,
	params: Record<string, unknown>,
	sessionId: string | undefined,
) => void;

/**
 * Which documents of a tab's main frame have loaded, as its debugger tells:
 * a load event (`Page.loadEventFired`, `Page.domContentEventFired`) is the
 * document the main frame last committed (`Page.frameNavigated`, by its
 * `loaderId`, the one `Page.navigate` answers with). A load heard before any
 * commit is a document's from before: not counted. Events of a frame's own
 * session (another site's frame) are not the page's.
 */
export class DocumentLoads {
	private committed: string | undefined;
	private readonly done = new Set<string>();

	constructor(private readonly event: string) {}

	hear(
		method: string,
		params: Readonly<Record<string, unknown>>,
		sessionId: string | undefined,
	): void {
		if (sessionId !== undefined) return;
		if (method === "Page.frameNavigated") {
			const frame = params["frame"] as
				| { parentId?: string; loaderId?: string }
				| undefined;
			if (frame === undefined || frame.parentId !== undefined) return;
			if (typeof frame.loaderId === "string") this.committed = frame.loaderId;
		} else if (method === this.event && this.committed !== undefined)
			this.done.add(this.committed);
	}

	/** Whether the document `loaderId` made has loaded; with none, any committed since. */
	loaded(loaderId: string | undefined): boolean {
		return loaderId === undefined
			? this.done.size > 0
			: this.done.has(loaderId);
	}
}

/** The longest a run may take, whatever `--timeout` says. */
export const SCRIPT_MAX_TIMEOUT_MS = 10 * 60_000;
export const SCRIPT_DEFAULT_TIMEOUT_MS = 60_000;

/** A tab as the script's API knows it. */
export interface ScriptTab {
	readonly id: number;
	readonly url: string;
	readonly incognito: boolean;
}

/** What DevHub does for a script: each call, and the tabs as they are now. */
export interface ScriptPort {
	call(op: string, args: Record<string, unknown>): Promise<unknown>;
	tabs(): readonly ScriptTab[];
	/** The tab `page` is, or none. */
	current(): number | undefined;
}

export interface ScriptOutcome {
	readonly ok: boolean;
	/** What the script returned, as JSON text; absent for `undefined`. */
	readonly value?: string;
	readonly logs: readonly string[];
	readonly message?: string;
	readonly stack?: string;
}

/** A run under way: ends on its own, or stopped. */
export interface ScriptRun {
	readonly done: Promise<ScriptOutcome>;
	/** Stop it now: the worker is terminated mid-statement. */
	stop(why: string): void;
	/** Tell the script of a tab that opened from another (`page.on('popup')`). */
	popup(page: number, opener: number): void;
}

/** Run a script's text in a worker of its own, against `port`. */
export function startScript(
	source: string,
	filename: string,
	port: ScriptPort,
	timeoutMs: number,
): ScriptRun {
	const logs: string[] = [];
	const worker = new Worker(WORKER_SOURCE, {
		eval: true,
		workerData: {
			source,
			filename,
			api: API_SOURCE,
			tabs: JSON.stringify({
				tabs: port.tabs(),
				current: port.current() ?? null,
			}),
		},
		env: {},
		stdout: true,
		stderr: true,
		resourceLimits: { maxOldGenerationSizeMb: 256 },
	});
	let settle: (outcome: ScriptOutcome) => void = () => undefined;
	let ended = false;
	const done = new Promise<ScriptOutcome>((resolve) => {
		settle = (outcome) => {
			if (ended) return;
			ended = true;
			clearTimeout(timer);
			void worker.terminate();
			resolve(outcome);
		};
	});
	const stop = (why: string): void => settle({ ok: false, logs, message: why });
	const timer = setTimeout(
		() =>
			stop(
				`スクリプトが ${String(timeoutMs)} ms を超えたので止めた ('--timeout <ms>' で ${String(SCRIPT_MAX_TIMEOUT_MS)} まで延ばせる)。`,
			),
		timeoutMs,
	);
	worker.on(
		"message",
		(message: { t: string; id?: number; op?: string; text?: string }) => {
			if (ended) return;
			if (message.t === "log") {
				logs.push(message.text ?? "");
				if (logs.length > 1000) logs.splice(0, 100);
			} else if (message.t === "done") {
				const answer = JSON.parse(message.text ?? "{}") as {
					ok: boolean;
					value?: string;
					message?: string;
					stack?: string;
				};
				settle({ ...answer, logs });
			} else if (message.t === "call") {
				const id = message.id!;
				let args: Record<string, unknown>;
				try {
					args = JSON.parse(message.text ?? "{}") as Record<string, unknown>;
				} catch {
					args = {};
				}
				port.call(message.op ?? "", args).then(
					(value) => reply(id, true, { value: value ?? null }),
					(failure: unknown) =>
						reply(id, false, {
							message:
								failure instanceof Error ? failure.message : String(failure),
						}),
				);
			}
		},
	);
	const reply = (id: number, ok: boolean, body: Record<string, unknown>) => {
		if (ended) return;
		worker.postMessage({
			t: "reply",
			id,
			ok,
			text: JSON.stringify({ ...body, tabs: port.tabs() }),
		});
	};
	worker.on("error", (error) =>
		settle({ ok: false, logs, message: error.message, stack: error.stack }),
	);
	worker.on("exit", () =>
		settle({ ok: false, logs, message: "スクリプトのワーカーが終了した。" }),
	);
	return {
		done,
		stop,
		popup: (page, opener) => {
			if (ended) return;
			worker.postMessage({
				t: "event",
				text: JSON.stringify({
					type: "popup",
					page,
					opener,
					tabs: port.tabs(),
				}),
			});
		},
	};
}

// ------------------------------------------------------------ DevHub's side

/** A step of a locator, as the API sends it. */
type TextMatch = string | { readonly source: string; readonly flags: string };
interface LocatorStep {
	readonly kind: "css" | "role" | "text" | "label" | "nth";
	readonly selector?: string;
	readonly role?: string;
	readonly name?: TextMatch;
	readonly text?: TextMatch;
	readonly exact?: boolean;
	readonly index?: number;
	readonly includeHidden?: boolean;
	readonly checked?: boolean;
	readonly disabled?: boolean;
	readonly level?: number;
}

/**
 * The page's side of a locator: the elements it matches now, in document
 * order, as Playwright's engines find them (a subset: CSS, role, text,
 * label). Run in the page's own world.
 */
const RESOLVE = String.raw`function (steps) {
  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const test = (value, want, exact) => {
    value = norm(value);
    if (want && typeof want === "object") return new RegExp(want.source, want.flags.replace("g", "")).test(value);
    want = norm(want);
    return exact ? value === want : value.toLowerCase().includes(want.toLowerCase());
  };
  const hidden = (el) => {
    if (el.closest('[aria-hidden="true"]')) return true;
    if (el.getClientRects().length === 0) return true;
    const style = getComputedStyle(el);
    return style.visibility === "hidden" || style.visibility === "collapse";
  };
  const INPUT_ROLES = { button: "button", submit: "button", reset: "button", image: "button", checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox", email: "textbox", tel: "textbox", text: "textbox", url: "textbox", password: "textbox", "": "textbox" };
  const roleOf = (el) => {
    const explicit = (el.getAttribute("role") || "").trim().split(/\s+/)[0];
    if (explicit) return explicit;
    const tag = el.localName;
    if (tag === "a" || tag === "area") return el.hasAttribute("href") ? "link" : "";
    if (tag === "button") return "button";
    if (tag === "input") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (type === "hidden") return "";
      if (type in INPUT_ROLES) return el.hasAttribute("list") && INPUT_ROLES[type] === "textbox" ? "combobox" : INPUT_ROLES[type];
      return "textbox";
    }
    if (tag === "textarea") return "textbox";
    if (tag === "select") return el.multiple || el.size > 1 ? "listbox" : "combobox";
    if (tag === "option") return "option";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "img") return el.getAttribute("alt") === "" ? "presentation" : "img";
    if (tag === "ul" || tag === "ol" || tag === "menu") return "list";
    if (tag === "li") return "listitem";
    if (tag === "nav") return "navigation";
    if (tag === "main") return "main";
    if (tag === "header") return "banner";
    if (tag === "footer") return "contentinfo";
    if (tag === "aside") return "complementary";
    if (tag === "form") return "form";
    if (tag === "dialog") return "dialog";
    if (tag === "table") return "table";
    if (tag === "tr") return "row";
    if (tag === "td") return "cell";
    if (tag === "th") return "columnheader";
    if (tag === "p") return "paragraph";
    if (tag === "hr") return "separator";
    if (tag === "progress") return "progressbar";
    if (tag === "article") return "article";
    if (tag === "section" && (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby"))) return "region";
    return "";
  };
  const textOf = (el) => el.innerText !== undefined ? el.innerText : el.textContent;
  const labelsOf = (el) => {
    const out = [];
    const by = el.getAttribute("aria-labelledby");
    if (by) for (const id of by.split(/\s+/)) { const one = document.getElementById(id); if (one) out.push(textOf(one)); }
    if (out.length) return [out.join(" ")];
    const aria = el.getAttribute("aria-label");
    if (aria) return [aria];
    if (el.labels) for (const label of el.labels) out.push(textOf(label));
    return out;
  };
  const nameOf = (el) => {
    const labels = labelsOf(el);
    if (labels.length) return labels.join(" ");
    const tag = el.localName;
    if (tag === "img") return el.getAttribute("alt") || el.getAttribute("title") || "";
    if (tag === "input") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (["button", "submit", "reset"].includes(type)) return el.value || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
      if (type === "image") return el.getAttribute("alt") || "";
      return el.getAttribute("title") || el.getAttribute("placeholder") || "";
    }
    if (tag === "textarea" || tag === "select") return el.getAttribute("title") || el.getAttribute("placeholder") || "";
    const role = roleOf(el);
    if (["button", "link", "heading", "option", "checkbox", "radio", "tab", "menuitem", "cell", "columnheader", "listitem", "row", "treeitem"].includes(role) || tag === "label") return textOf(el);
    return el.getAttribute("title") || "";
  };
  // A document just committed has no root element until its parser makes one: no elements yet.
  const below = (root) => [...(root && root.querySelectorAll ? root.querySelectorAll("*") : [])];
  const SKIP = new Set(["script", "style", "head", "title", "noscript", "template", "meta", "link"]);
  let set = [document];
  for (const step of steps) {
    if (step.kind === "nth") {
      const one = step.index < 0 ? set[set.length + step.index] : set[step.index];
      set = one === undefined ? [] : [one];
      continue;
    }
    const found = new Set();
    for (const root of set) {
      let candidates;
      if (step.kind === "css") candidates = [...root.querySelectorAll(step.selector)];
      else candidates = below(root === document ? document.documentElement : root).filter((el) => !SKIP.has(el.localName));
      if (root !== document && step.kind === "css") candidates = candidates.filter((el) => el !== root);
      for (const el of candidates) {
        let ok = true;
        if (step.kind === "role") {
          ok = roleOf(el) === step.role && (step.includeHidden === true || !hidden(el));
          if (ok && step.name !== undefined) ok = test(nameOf(el), step.name, step.exact);
          if (ok && step.checked !== undefined) ok = (el.checked === true || el.getAttribute("aria-checked") === "true") === step.checked;
          if (ok && step.disabled !== undefined) ok = (el.disabled === true || el.getAttribute("aria-disabled") === "true") === step.disabled;
          if (ok && step.level !== undefined) ok = Number((el.localName.match(/^h([1-6])$/) || [])[1] || el.getAttribute("aria-level")) === step.level;
        } else if (step.kind === "text") {
          ok = test(textOf(el), step.text, step.exact) && ![...el.children].some((child) => !SKIP.has(child.localName) && test(textOf(child), step.text, step.exact));
        } else if (step.kind === "label") {
          if (el.localName === "label") ok = false;
          else ok = labelsOf(el).some((one) => test(one, step.text, step.exact));
        }
        if (ok) found.add(el);
      }
    }
    set = [...found].sort((a, b) => a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }
  return set.filter((el) => el !== document);
}`;

/** The engines a selector names that DevHub's `locator` does not speak. */
const ENGINE =
	/^\s*(?:text|role|xpath|id|data-testid|internal|nth|visible|has|css)=|>>|^\s*\/\//u;

interface Resolved {
	readonly arrayId: string;
	readonly count: number;
}

const GROUP = "devhub-script";

/**
 * One run's DevHub side: the calls a script makes, each on the tab it
 * names, through a debugger client of the run's own.
 */
class ScriptHost implements ScriptPort {
	private readonly clients = new Map<number, MuxClient>();
	private currentTab: number | undefined;
	stopped: string | undefined;

	constructor(
		private readonly driver: BrowserDriver,
		private readonly browser: WorkspaceBrowser,
		private readonly caller: DriverCaller,
		private readonly gate: () => string | undefined,
	) {
		const tabs = browser.tabs();
		let current: BrowserTab | undefined;
		try {
			current = tabs.length === 0 ? undefined : driver.target(undefined);
		} catch {
			current = undefined;
		}
		this.currentTab = current?.id;
	}

	tabs(): readonly ScriptTab[] {
		// Listing loads nothing: a tab not loaded yet is listed as it was
		// kept, and loaded once the script uses its page (`client`).
		return this.browser.tabs().map((tab) => ({
			id: tab.id,
			url: pageOf(tab).url,
			incognito: tab.incognito,
		}));
	}

	current(): number | undefined {
		return this.currentTab;
	}

	dispose(): void {
		for (const client of this.clients.values()) {
			void client
				.send("Runtime.releaseObjectGroup", { objectGroup: GROUP })
				.catch(() => undefined)
				.finally(() => client.close());
		}
		this.clients.clear();
	}

	private tab(id: unknown): BrowserTab {
		const tab = this.browser.tabs().find((one) => one.id === id);
		if (tab === undefined)
			throw new Error(
				"そのページは閉じている。開いているページは browser.tabs() で見る。",
			);
		return tab;
	}

	private async client(tab: BrowserTab): Promise<MuxClient> {
		let client = this.clients.get(tab.id);
		if (client === undefined) {
			await this.driver.prepare(tab, false);
			client = tab.mux.open(
				(method, params, sessionId) => {
					for (const waiter of [...(this.events.get(tab.id) ?? [])])
						waiter(method, params, sessionId);
				},
				{ gate: this.gate },
			);
			this.clients.set(tab.id, client);
		}
		return client;
	}

	private readonly events = new Map<number, Set<PageListener>>();

	/**
	 * The load (`event`) of a document the tab's main frame commits from now
	 * on: `loaded(loaderId)` resolves once the document that navigation made
	 * has loaded, or rejects after `timeout`.
	 */
	private documentLoad(
		tab: BrowserTab,
		event: string,
		timeout: number,
		what: string,
	): {
		loaded: (loaderId: string | undefined) => Promise<void>;
		cancel: () => void;
	} {
		let set = this.events.get(tab.id);
		if (set === undefined) {
			set = new Set();
			this.events.set(tab.id, set);
		}
		const listeners = set;
		const loads = new DocumentLoads(event);
		let check: () => void = () => undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const listener: PageListener = (method, params, sessionId) => {
			loads.hear(method, params, sessionId);
			check();
		};
		const cancel = () => {
			listeners.delete(listener);
			if (timer !== undefined) clearTimeout(timer);
		};
		listeners.add(listener);
		const loaded = (loaderId: string | undefined) =>
			new Promise<void>((resolve, reject) => {
				check = () => {
					if (!loads.loaded(loaderId)) return;
					cancel();
					resolve();
				};
				timer = setTimeout(() => {
					cancel();
					reject(new Error(`${what}: Timeout ${String(timeout)}ms exceeded.`));
				}, timeout);
				check();
			});
		return { loaded, cancel };
	}

	/** One action of the script's: held while the person has the browser, and logged. */
	private async act<T>(
		tab: BrowserTab,
		action: string,
		target: string | undefined,
		textLength: number | undefined,
		run: () => Promise<T>,
	): Promise<T> {
		const record = (outcome: "ok" | "refused" | "failed", detail?: string) =>
			this.browser.audit.record({
				agentId: this.caller.agentId,
				road: "script",
				tab: tab.id,
				url: tab.contents.getURL(),
				action,
				...(target === undefined ? {} : { target }),
				...(textLength === undefined ? {} : { textLength }),
				...(detail === undefined ? {} : { detail }),
				outcome,
			});
		try {
			const value = await this.browser.control.held(
				`${action}${target === undefined ? "" : ` ${target}`}`,
				async () => {
					// Stopped while it waited for the person: nothing more is done.
					if (this.stopped !== undefined) throw new Error(this.stopped);
					this.browser.touch(tab, this.caller.agentId);
					return run();
				},
			);
			record("ok");
			return value;
		} catch (failure) {
			const why = failure instanceof Error ? failure.message : String(failure);
			record(failure instanceof NotTheAgentsTurn ? "refused" : "failed", why);
			throw failure;
		}
	}

	/**
	 * One call of the script's, its answer masked before the script sees it
	 * (`docs/secrets.md`, "Masking"): a script can transform what it reads
	 * (a field's value, the page's text) before it returns it, so the mask
	 * comes first, here.
	 */
	async call(op: string, args: Record<string, unknown>): Promise<unknown> {
		const redactions = this.driver.secrets?.credentials?.redactions;
		try {
			const value = await this.perform(op, args);
			return redactions === undefined ? value : maskedData(value, redactions);
		} catch (failure: unknown) {
			if (redactions !== undefined && failure instanceof Error)
				failure.message = redactions.apply(failure.message);
			throw failure;
		}
	}

	private async perform(
		op: string,
		args: Record<string, unknown>,
	): Promise<unknown> {
		if (this.stopped !== undefined) throw new Error(this.stopped);
		switch (op) {
			case "sleep": {
				const ms = Math.max(
					0,
					Math.min(Number(args["ms"]) || 0, SCRIPT_MAX_TIMEOUT_MS),
				);
				await new Promise((done) => setTimeout(done, ms));
				return null;
			}
			case "tabs":
				return null;
			case "newTab": {
				const url = String(args["url"]);
				if (!agentNavigable(url))
					throw new Error(`browser.newTab: ${notNavigableMessage(url)}`);
				const shut = this.gate();
				if (shut !== undefined) throw new NotTheAgentsTurn(shut);
				await this.browser.control.held("タブを開いている", async () => {
					if (this.stopped !== undefined) throw new Error(this.stopped);
					return null;
				});
				const tab = await this.browser.openTab(url, {
					disposition: "foreground",
					incognito: args["incognito"] === true,
					...(typeof args["container"] === "string"
						? { named: args["container"] }
						: {}),
				});
				this.browser.touch(tab, this.caller.agentId);
				this.browser.audit.record({
					agentId: this.caller.agentId,
					road: "script",
					tab: tab.id,
					url,
					action: "newTab",
					...(tab.incognito ? { detail: containerWords(tab) } : {}),
					outcome: "ok",
				});
				return {
					id: tab.id,
					url: tab.contents.getURL(),
					incognito: tab.incognito,
				};
			}
			case "cookies": {
				const urls = (args["urls"] as unknown[] | undefined) ?? [];
				const all = await this.browser.cookies();
				const hosts = urls.map((one) => {
					try {
						return new URL(String(one)).hostname;
					} catch {
						return String(one);
					}
				});
				return all
					.filter(
						(cookie) =>
							hosts.length === 0 ||
							hosts.some((host) => {
								const domain = (cookie.domain ?? "").replace(/^\./u, "");
								return host === domain || host.endsWith(`.${domain}`);
							}),
					)
					.map((cookie) => ({
						name: cookie.name,
						value: cookie.value,
						domain: cookie.domain ?? "",
						path: cookie.path ?? "/",
						expires: cookie.expirationDate ?? -1,
						httpOnly: cookie.httpOnly ?? false,
						secure: cookie.secure ?? false,
						sameSite: cookie.sameSite ?? "unspecified",
					}));
			}
			default:
				return this.pageCall(op, args);
		}
	}

	private async pageCall(
		op: string,
		args: Record<string, unknown>,
	): Promise<unknown> {
		const tab = this.tab(args["page"]);
		const client = await this.client(tab);
		const timeout = Math.max(0, Number(args["timeout"] ?? 30_000));
		switch (op) {
			case "url":
				return tab.contents.getURL();
			case "title":
				return tab.contents.getTitle();
			case "goto":
			case "reload": {
				const url = op === "goto" ? String(args["url"]) : tab.contents.getURL();
				if (op === "goto" && !agentNavigable(url))
					throw new Error(`page.goto: ${notNavigableMessage(url)}`);
				return this.act(tab, op, url, undefined, async () => {
					const until = String(args["waitUntil"] ?? "load");
					if (!["load", "domcontentloaded", "commit"].includes(until))
						throw new Error(
							`page.${op}: waitUntil ${JSON.stringify(until)} は DevHub のブラウザでは使えない。使えるのは 'load'・'domcontentloaded'・'commit'。`,
						);
					// Heard from before the command, since its document may load
					// before the command answers; and only that document's load
					// counts — a new tab's about:blank can still be loading.
					const waiting =
						until === "commit"
							? undefined
							: this.documentLoad(
									tab,
									until === "load"
										? "Page.loadEventFired"
										: "Page.domContentEventFired",
									timeout,
									`page.${op}`,
								);
					try {
						// Reload: whichever document the main frame commits next.
						let loaderId: string | undefined;
						if (op === "goto") {
							const result = (await client.send("Page.navigate", { url })) as {
								errorText?: string;
								loaderId?: string;
							};
							if (result.errorText !== undefined && result.errorText.length > 0)
								throw new Error(`page.goto: ${result.errorText} at ${url}`);
							// None: a navigation within the document (a #fragment),
							// done as it answers; no document loads.
							if (result.loaderId === undefined) return null;
							loaderId = result.loaderId;
						} else await client.send("Page.reload", {});
						await waiting?.loaded(loaderId);
					} finally {
						waiting?.cancel();
					}
					return null;
				});
			}
			case "loadState": {
				const state = String(args["state"] ?? "load");
				if (state !== "load" && state !== "domcontentloaded")
					throw new Error(
						`page.waitForLoadState(${JSON.stringify(state)}) は DevHub のブラウザでは使えない。使えるのは 'load' と 'domcontentloaded'。`,
					);
				const deadline = Date.now() + timeout;
				for (;;) {
					const ready = await this.value(client, "document.readyState");
					if (
						ready === "complete" ||
						(state === "domcontentloaded" && ready === "interactive")
					)
						return null;
					if (Date.now() >= deadline)
						throw new Error(
							`page.waitForLoadState: Timeout ${String(timeout)}ms exceeded (the page is ${String(ready)}).`,
						);
					await new Promise((done) => setTimeout(done, 50));
					if (this.stopped !== undefined) throw new Error(this.stopped);
				}
			}
			case "content":
				return this.value(
					client,
					"(document.doctype ? new XMLSerializer().serializeToString(document.doctype) : '') + document.documentElement.outerHTML",
				);
			case "ariaSnapshot":
				return this.driver.snapshot(client);
			case "evaluate":
				return this.act(tab, "evaluate", undefined, undefined, async () => {
					agentScript(tab, "Runtime.evaluate");
					const expression = String(args["expression"]);
					const text =
						args["isFunction"] === true
							? `(${expression})(${args["hasArg"] === true ? JSON.stringify(args["arg"]) : ""})`
							: expression;
					const result = (await client.send("Runtime.evaluate", {
						expression: text,
						returnByValue: true,
						awaitPromise: true,
					})) as EvaluateResult;
					if (result.exceptionDetails !== undefined)
						throw new Error(
							`page.evaluate: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "例外"}`,
						);
					return result.result.value ?? null;
				});
			case "screenshot":
				return this.act(tab, "screenshot", undefined, undefined, async () => {
					const shown = await screenshotRefusal(tab);
					if (shown !== undefined) throw new NotTheAgentsTurn(shown);
					const type = args["type"] === "jpeg" ? "jpeg" : "png";
					const { data } = (await client.send("Page.captureScreenshot", {
						format: type,
						...(type === "jpeg" ? { quality: 90 } : {}),
						...(args["fullPage"] === true
							? { captureBeyondViewport: true }
							: {}),
					})) as { data: string };
					const path = args["path"];
					if (typeof path === "string") {
						if (!this.caller.local)
							throw new Error(
								"page.screenshot({ path }) はこの Mac に書くが、あなたはホストで動いている。path を省き、返る base64 を使う。",
							);
						const file = isAbsolute(path)
							? path
							: resolve(this.caller.cwd, path);
						mkdirSync(dirname(file), { recursive: true });
						writeFileSync(file, Buffer.from(data, "base64"));
					}
					return data;
				});
			case "bringToFront":
				return this.act(tab, "bringToFront", undefined, undefined, async () => {
					this.browser.activate(tab.id);
					await this.driver.prepare(tab, true);
					this.currentTab = tab.id;
					return null;
				});
			case "close":
				return this.act(tab, "close", undefined, undefined, async () => {
					this.clients.get(tab.id)?.close();
					this.clients.delete(tab.id);
					this.browser.closeTab(tab.id);
					return null;
				});
			case "fillLogin":
				return this.act(tab, "fill-login", undefined, undefined, async () => {
					const user = args["user"];
					const outcome = await fillLogin(
						this.driver.fillContext(tab, this.caller, "script"),
						{
							...(typeof user === "string" ? { user } : {}),
							otp: args["otp"] === true,
						},
					);
					return {
						user: outcome.data["user"],
						filled: true,
						...(typeof outcome.data["passwordLength"] === "number"
							? { passwordLength: outcome.data["passwordLength"] }
							: {}),
						...(typeof outcome.data["codeLength"] === "number"
							? { codeLength: outcome.data["codeLength"] }
							: {}),
					};
				});
			case "locator":
				return this.locator(
					tab,
					client,
					String(args["action"]),
					(args["steps"] as LocatorStep[]) ?? [],
					String(args["description"] ?? "locator"),
					(args["args"] as Record<string, unknown>) ?? {},
				);
			default:
				throw new Error(`${op} は DevHub のブラウザでは使えない。`);
		}
	}

	private async value(client: MuxClient, expression: string): Promise<unknown> {
		const result = (await client.send("Runtime.evaluate", {
			expression,
			returnByValue: true,
		})) as EvaluateResult;
		return result.result.value;
	}

	/** The elements a locator matches now, as an array in the page. */
	private async resolve(
		client: MuxClient,
		steps: readonly LocatorStep[],
	): Promise<Resolved> {
		for (const step of steps)
			if (step.kind === "css" && ENGINE.test(step.selector ?? ""))
				throw new Error(
					`${JSON.stringify(step.selector)}: DevHub のブラウザの locator() は CSS だけを取る。ほかの探し方は getByRole・getByText・getByLabel。`,
				);
		const result = (await client.send("Runtime.evaluate", {
			expression: `(${RESOLVE})(${JSON.stringify(steps)})`,
			objectGroup: GROUP,
		})) as EvaluateResult & { result: { objectId?: string } };
		if (
			result.exceptionDetails !== undefined ||
			result.result.objectId === undefined
		)
			throw new Error(
				`locator を解決できなかった: ${result.exceptionDetails?.exception?.description ?? result.exceptionDetails?.text ?? "答えなし"}`,
			);
		const arrayId = result.result.objectId;
		const count = await this.on(
			client,
			arrayId,
			"function(){ return this.length; }",
		);
		return { arrayId, count: Number(count) };
	}

	private async on(
		client: MuxClient,
		objectId: string,
		functionDeclaration: string,
		args: readonly unknown[] = [],
	): Promise<unknown> {
		const result = (await client.send("Runtime.callFunctionOn", {
			objectId,
			functionDeclaration,
			arguments: args.map((value) => ({ value })),
			returnByValue: true,
			awaitPromise: true,
		})) as EvaluateResult;
		if (result.exceptionDetails !== undefined)
			throw new Error(
				result.exceptionDetails.exception?.description ??
					result.exceptionDetails.text ??
					"例外",
			);
		return result.result.value;
	}

	/** The one element a locator matches, or why not: none, or more than one. */
	private async only(
		client: MuxClient,
		steps: readonly LocatorStep[],
		description: string,
		action: string,
	): Promise<{ arrayId: string; node: number }> {
		const { arrayId, count } = await this.resolve(client, steps);
		if (count === 0)
			throw new Error(
				`locator.${action}: いま ${description} に一致する要素がない。DevHub のブラウザは要素が現れるのを待たない。ページがまだ準備中なら、先に await ${description}.waitFor() する。`,
			);
		if (count > 1)
			throw new Error(
				`locator.${action}: strict mode violation: ${description} resolved to ${String(count)} elements. 絞り込む (名前、.first()、.nth(i))。`,
			);
		const element = (await client.send("Runtime.callFunctionOn", {
			objectId: arrayId,
			functionDeclaration: "function(){ return this[0]; }",
			objectGroup: GROUP,
		})) as { result: { objectId?: string } };
		const { node } = (await client.send("DOM.describeNode", {
			objectId: element.result.objectId,
		})) as { node: { backendNodeId: number } };
		return { arrayId, node: node.backendNodeId };
	}

	private async locator(
		tab: BrowserTab,
		client: MuxClient,
		action: string,
		steps: readonly LocatorStep[],
		description: string,
		args: Record<string, unknown>,
	): Promise<unknown> {
		const first = (
			arrayId: string,
			body: string,
			values: readonly unknown[] = [],
		) =>
			this.on(
				client,
				arrayId,
				`function(...a){ const el = this[0]; ${body} }`,
				values,
			);
		switch (action) {
			case "count":
				return (await this.resolve(client, steps)).count;
			case "isVisible": {
				const { arrayId, count } = await this.resolve(client, steps);
				if (count === 0) return false;
				if (count > 1)
					throw new Error(
						`locator.isVisible: strict mode violation: ${description} resolved to ${String(count)} elements.`,
					);
				return first(arrayId, VISIBLE);
			}
			case "textContent":
			case "innerText":
			case "inputValue":
			case "getAttribute":
			case "isChecked": {
				const { arrayId } = await this.only(client, steps, description, action);
				const body =
					action === "textContent"
						? "return el.textContent;"
						: action === "innerText"
							? "return el.innerText;"
							: action === "inputValue"
								? "if (!('value' in el)) throw new Error('<input>・<textarea>・<select> 要素ではない'); return el.value;"
								: action === "getAttribute"
									? "return el.getAttribute(a[0]);"
									: "if (el.type === 'checkbox' || el.type === 'radio') return el.checked; const v = el.getAttribute('aria-checked'); if (v === null) throw new Error('チェックボックスでもラジオボタンでもない'); return v === 'true';";
				return first(
					arrayId,
					body,
					action === "getAttribute" ? [args["name"]] : [],
				);
			}
			case "waitFor": {
				const state = String(args["state"] ?? "visible");
				if (!["visible", "hidden", "attached", "detached"].includes(state))
					throw new Error(
						`locator.waitFor: state ${JSON.stringify(state)} は visible・hidden・attached・detached のどれでもない。`,
					);
				const timeout = Math.max(0, Number(args["timeout"] ?? 30_000));
				const deadline = Date.now() + timeout;
				for (;;) {
					const { arrayId, count } = await this.resolve(client, steps);
					if (count > 1 && (state === "visible" || state === "attached"))
						throw new Error(
							`locator.waitFor: strict mode violation: ${description} resolved to ${String(count)} elements.`,
						);
					const visible = count === 1 ? await first(arrayId, VISIBLE) : false;
					const held =
						state === "attached"
							? count === 1
							: state === "detached"
								? count === 0
								: state === "visible"
									? visible === true
									: count === 0 || visible !== true;
					await client
						.send("Runtime.releaseObject", { objectId: arrayId })
						.catch(() => undefined);
					if (held) return null;
					if (Date.now() >= deadline)
						throw new Error(
							`locator.waitFor: Timeout ${String(timeout)}ms exceeded waiting for ${description} to be ${state}.`,
						);
					await new Promise((done) => setTimeout(done, 100));
					if (this.stopped !== undefined) throw new Error(this.stopped);
				}
			}
			case "click":
			case "hover":
				return this.act(
					tab,
					`locator.${action}`,
					description,
					undefined,
					async () => {
						const { node } = await this.only(
							client,
							steps,
							description,
							action,
						);
						const point = await this.driver.center(client, node);
						const modifiers = (
							(args["modifiers"] as string[] | undefined) ?? []
						).reduce((bits, one) => bits | (MODIFIERS[one] ?? 0), 0);
						await client.send("Input.dispatchMouseEvent", {
							type: "mouseMoved",
							x: point.x,
							y: point.y,
							modifiers,
						});
						if (action === "hover") return null;
						const button = String(args["button"] ?? "left");
						const clicks = Math.max(1, Number(args["clickCount"] ?? 1));
						for (let count = 1; count <= clicks; count++) {
							for (const type of ["mousePressed", "mouseReleased"]) {
								await client.send("Input.dispatchMouseEvent", {
									type,
									x: point.x,
									y: point.y,
									button,
									clickCount: count,
									modifiers,
								});
							}
						}
						return null;
					},
				);
			case "fill":
			case "type":
			case "press": {
				const text = String(
					args[
						action === "fill" ? "value" : action === "type" ? "text" : "key"
					] ?? "",
				);
				return this.act(
					tab,
					`locator.${action}`,
					description,
					action === "press" ? undefined : text.length,
					async () => {
						const { arrayId, node } = await this.only(
							client,
							steps,
							description,
							action,
						);
						if (action === "fill") {
							const editable = await first(
								arrayId,
								"return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable;",
							);
							if (editable !== true)
								throw new Error(
									`locator.fill: ${description} は <input>・<textarea>・[contenteditable] 要素ではない。`,
								);
						}
						await client.send("DOM.focus", { backendNodeId: node });
						if (action === "fill") {
							await first(
								arrayId,
								"if (typeof el.select === 'function') el.select(); else if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }",
							);
							if (text.length === 0) await this.driver.press(client, "Delete");
							else await client.send("Input.insertText", { text });
						} else if (action === "type") {
							for (const char of text)
								await this.driver.press(client, char === "\n" ? "Enter" : char);
						} else await this.driver.press(client, text);
						return null;
					},
				);
			}
			case "check":
				return this.act(
					tab,
					args["checked"] === false ? "locator.uncheck" : "locator.check",
					description,
					undefined,
					async () => {
						const want = args["checked"] !== false;
						const { arrayId, node } = await this.only(
							client,
							steps,
							description,
							"check",
						);
						const state = () =>
							first(
								arrayId,
								"if (el.type === 'checkbox' || el.type === 'radio') return el.checked; const v = el.getAttribute('aria-checked'); return v === null ? null : v === 'true';",
							);
						const before = await state();
						if (before === null)
							throw new Error(
								`locator.check: ${description} はチェックボックスでもラジオボタンでもない。`,
							);
						if (before === want) return null;
						const point = await this.driver.center(client, node);
						for (const type of ["mousePressed", "mouseReleased"])
							await client.send("Input.dispatchMouseEvent", {
								type,
								x: point.x,
								y: point.y,
								button: "left",
								clickCount: 1,
							});
						if ((await state()) !== want)
							throw new Error(
								`locator.check: ${description} をクリックしても状態が変わらなかった。`,
							);
						return null;
					},
				);
			case "selectOption":
				return this.act(
					tab,
					"locator.selectOption",
					description,
					undefined,
					async () => {
						const { arrayId } = await this.only(
							client,
							steps,
							description,
							"selectOption",
						);
						const result = (await first(
							arrayId,
							"const wanted = a[0]; if (!(el instanceof HTMLSelectElement)) return { error: '<select> 要素ではない' }; const options = [...el.options]; const found = wanted.map((w) => options.find((o) => (w.value !== undefined && o.value === w.value) || (w.label !== undefined && o.label === w.label) || (w.index !== undefined && o.index === w.index) || (w.value !== undefined && w.label === undefined && o.label === w.value))); const lost = wanted.filter((w, i) => !found[i]); if (lost.length) return { error: 'it has no option ' + lost.map((w) => JSON.stringify(w)).join(', ') }; for (const o of options) o.selected = found.includes(o); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return { values: found.map((o) => o.value) };",
							[args["values"]],
						)) as { error?: string; values?: string[] };
						if (result.error !== undefined)
							throw new Error(
								`locator.selectOption: ${description}: ${result.error}`,
							);
						return result.values ?? [];
					},
				);
			default:
				throw new Error(`locator.${action} は DevHub のブラウザでは使えない。`);
		}
	}
}

const VISIBLE =
	"const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.visibility !== 'collapse';";

const MODIFIERS: Readonly<Record<string, number>> = {
	Alt: 1,
	Control: 2,
	ControlOrMeta: 4,
	Meta: 4,
	Shift: 8,
};

interface EvaluateResult {
	readonly result: { readonly value?: unknown };
	readonly exceptionDetails?: {
		readonly text?: string;
		readonly exception?: { readonly description?: string };
	};
}

/** A failed run: the CLI exits non-zero with this. */
export class ScriptFailed extends Error {}

/** `browser run`, for the driver: the run and its answer. */
export async function runBrowserScript(
	driver: BrowserDriver,
	browser: WorkspaceBrowser,
	command: {
		readonly filename: string;
		readonly source?: string;
		readonly timeoutMs: number;
	},
	caller: DriverCaller,
): Promise<DriverAnswer> {
	if (command.source === undefined)
		throw new Error(
			`${command.filename} を読めなかったため、動かすスクリプトがない。`,
		);
	const gate = () =>
		browser.control.isOff() ? offMessage(browser) : undefined;
	const host = new ScriptHost(driver, browser, caller, gate);
	const run = startScript(
		command.source,
		command.filename,
		host,
		Math.min(Math.max(1, command.timeoutMs), SCRIPT_MAX_TIMEOUT_MS),
	);
	const stopOff = browser.control.onSwitchedOff(() => {
		host.stopped = offMessage(browser);
		run.stop(`止めた: ${host.stopped}`);
	});
	const stopPopups = browser.onTabAdded((tab) => {
		if (tab.openerId !== undefined) run.popup(tab.id, tab.openerId);
	});
	let outcome: ScriptOutcome;
	try {
		outcome = await run.done;
	} finally {
		host.stopped ??= "スクリプトは終了した。";
		stopOff();
		stopPopups();
		host.dispose();
	}
	const consoleText =
		outcome.logs.length === 0
			? ""
			: `\n\n### Console\n${outcome.logs.join("\n")}`;
	if (!outcome.ok) {
		throw new ScriptFailed(
			`${outcome.message ?? "スクリプトが失敗した"}${
				outcome.stack === undefined ? "" : `\n${scriptStack(outcome.stack)}`
			}${consoleText}`,
		);
	}
	const value =
		outcome.value === undefined
			? undefined
			: (JSON.parse(outcome.value) as unknown);
	return {
		message: `### Result\n${
			value === undefined ? "undefined" : JSON.stringify(value, null, 2)
		}${consoleText}`,
		data: { result: value ?? null, console: outcome.logs },
	};
}

/** A stack's frames in the script, not DevHub's API around it. */
function scriptStack(stack: string): string {
	return stack
		.split("\n")
		.filter(
			(line) =>
				!line.includes("devhub-browser-api.js") && !line.includes("node:"),
		)
		.join("\n");
}

function offMessage(browser: WorkspaceBrowser): string {
	return (
		browser.control.offReason() ??
		"このエージェントにはブラウザが許可されていない。"
	);
}
