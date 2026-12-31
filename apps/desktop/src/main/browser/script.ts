import { ok } from "../../model/result.js";
/**
 * `devhub --tell browser run <script.js|->`: an Agent's script against a
 * Playwright-like API, run in DevHub (`docs/browser.md`, "How Agents drive it: a script").
 *
 * The script sees `page` (its current tab), `browser`, `context` and
 * `console` as globals and may `await` at the top; what it `return`s comes
 * back as the result, with what it logged. It runs in a sandboxed page of its
 * own (`scriptPage.ts`), and what it can do is what it asks for here.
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

import type { DriverAnswer } from "./verbs.js";
import { clamp } from "../../model/clamp.js";
import { listIn } from "../../model/record.js";
import { answerPart, resultPart } from "../cli/answerPart.js";
import { later } from "../../model/later.js";
import type { PageId } from "../../model/ids.js";
import { programSaid } from "../../model/programSaid.js";
import { containerWords, keeps } from "../../model/browserContainer.js";
import { resolve } from "node:path";
import { Script } from "node:vm";
import {
	type AskedOfLocator,
	type AskedOfPage,
	type AskedOfRun,
	type LocatorAction,
	type LocatorStep,
	type ScriptOperation,
	WAIT_MS,
	fromScript,
	timedOut,
	wrapped,
	type ScriptTab,
	type ToScript,
} from "../../browserScript/protocol.js";
import { writeAgentFile } from "./agentFile.js";
import { act, type AgentAct } from "./agentAct.js";
import { outsideCookie, cookieHost } from "./cookieShapes.js";
import type { MuxClient, DebuggerEventListener } from "./debuggerMux.js";
import { handedOut } from "../secrets/handedOut.js";
import {
	callRefusal,
	waitedOut,
	WHOLE_NAMES,
	wholeSteps,
} from "./filledPage.js";
import { NotAllowed } from "./policy.js";
import { type BrowserDriver, type DriverCaller } from "./driver.js";
import { MODIFIER_BITS } from "./keys.js";
import { fillLogin } from "./loginFill.js";
import { capture, evaluate, goTo, reload } from "./pageActs.js";
import {
	CHECKED,
	chooseOptions,
	fillElement,
	setChecked,
	type WantedOption,
} from "./pageFill.js";
import {
	clickElement,
	hoverElement,
	pageSnapshot,
	pressKey,
	typeKeys,
} from "./pageHands.js";
import { thrownWords, type EvaluateResult } from "./pageThrown.js";
import { openScriptPage, type ScriptPage } from "./scriptPage.js";
import {
	pageOf,
	type BrowserTab,
	type WorkspaceBrowser,
	resultShown,
} from "./types.js";
import { SCRIPT_MAX_TIMEOUT_MS } from "../../model/scriptLimits.js";
import { Refusal } from "../../model/refusal.js";
import { failureAnswer } from "../../model/failure.js";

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
		cdpSession: string | undefined,
	): void {
		if (cdpSession !== undefined) return;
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

/** What DevHub does for a script: each call, and the tabs as they are now. */
export interface ScriptPort {
	call(op: string, args: Record<string, unknown>): Promise<unknown>;
	tabs(): readonly ScriptTab[];
	/** The tab `page` is, or none. */
	current(): PageId | undefined;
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
	/** Stop it now: its page goes, mid-statement. */
	stop(why: string): void;
	/** Tell the script of a tab that opened from another (`page.on('popup')`). */
	popup(pageId: PageId, openerId: PageId): void;
}

/** Run a script's text in a page of its own (`openPage`), against `port`. */
export function startScript(
	source: string,
	filename: string,
	port: ScriptPort,
	timeoutMs: number,
	openPage: () => ScriptPage = openScriptPage,
): ScriptRun {
	const logs: string[] = [];
	let dropped = 0;
	const wrong = syntaxError(source, filename);
	if (wrong !== undefined)
		return {
			done: Promise.resolve({ ok: false, logs, ...wrong }),
			stop: () => undefined,
			popup: () => undefined,
		};
	const page = openPage();
	let settle: (outcome: ScriptOutcome) => void = () => undefined;
	let ended = false;
	const done = new Promise<ScriptOutcome>((resolve) => {
		settle = (outcome) => {
			if (ended) return;
			ended = true;
			clearTimeout(timer);
			page.close();
			resolve(
				dropped === 0
					? outcome
					: {
							...outcome,
							logs: [
								`(DevHub: ログが多いので、ここより前の ${String(dropped)} 件は捨てた)`,
								...outcome.logs,
							],
						},
			);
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
	const post = (message: ToScript): void => {
		if (!ended) page.post(message);
	};
	const hear = (data: unknown): void => {
		if (ended) return;
		const said = fromScript(data);
		if (said === undefined) {
			stop("スクリプトのページが DevHub に読めないものを送ったので止めた。");
			return;
		}
		if (said.kind === "log") {
			logs.push(said.text);
			if (logs.length > 1000) dropped += logs.splice(0, 100).length;
		} else if (said.kind === "done") {
			const { kind: _done, ...outcome } = said;
			settle({ ...outcome, logs });
		} else
			void answer(said.op, said.args).then(
				(value) =>
					post({
						kind: "reply",
						id: said.id,
						ok: true,
						value: value ?? null,
						tabs: port.tabs(),
					}),
				(failure: unknown) =>
					post({
						kind: "reply",
						id: said.id,
						ok: false,
						message: failureAnswer(failure),
						tabs: port.tabs(),
					}),
			);
	};
	const answer = async (op: string, args: string): Promise<unknown> =>
		port.call(op, JSON.parse(args) as Record<string, unknown>);
	page.run(
		{
			source,
			filename,
			tabs: port.tabs(),
			current: port.current() ?? null,
		},
		hear,
		(reason) => stop(`スクリプトのページが終了した (${reason})。`),
	);
	return {
		done,
		stop,
		popup: (popup, openerId) =>
			post({ kind: "popup", page: popup, opener: openerId, tabs: port.tabs() }),
	};
}

/**
 * What is wrong with the script's text, by its file's lines, found by
 * reading it: nothing of it runs here.
 */
function syntaxError(
	source: string,
	filename: string,
): { message: string; stack?: string } | undefined {
	try {
		new Script(wrapped(source), { filename });
		return undefined;
	} catch (failure) {
		if (!(failure instanceof SyntaxError)) throw failure;
		return {
			message: failure.message,
			...(failure.stack === undefined ? {} : { stack: failure.stack }),
		};
	}
}

// ------------------------------------------------------------ DevHub's side

/**
 * The page's side of a locator: the elements it matches now, in document
 * order, as Playwright's engines find them (a subset: CSS, role, text,
 * label). Run in the page's own world.
 */
const RESOLVE = String.raw`function (steps) {
  const norm = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const test = (value, want, { exact, whole }) => {
    value = norm(value);
    if (want && typeof want === "object") return new RegExp(want.source, want.flags.replace("g", "")).test(value);
    want = norm(want);
    if (exact) return value === want;
    value = value.toLowerCase();
    want = want.toLowerCase();
    return whole ? value === want : value.includes(want);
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
  const checkedOf = ${CHECKED};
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
          if (ok && step.name !== undefined) ok = test(nameOf(el), step.name, step);
          if (ok && step.checked !== undefined) ok = (checkedOf(el) === true) === step.checked;
          if (ok && step.disabled !== undefined) ok = (el.disabled === true || el.getAttribute("aria-disabled") === "true") === step.disabled;
          if (ok && step.level !== undefined) ok = Number((el.localName.match(/^h([1-6])$/) || [])[1] || el.getAttribute("aria-level")) === step.level;
        } else if (step.kind === "text") {
          ok = test(textOf(el), step.text, step) && ![...el.children].some((child) => !SKIP.has(child.localName) && test(textOf(child), step.text, step));
        } else if (step.kind === "label") {
          if (el.localName === "label") ok = false;
          else ok = labelsOf(el).some((one) => test(one, step.text, step));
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
	private readonly clients = new Map<PageId, MuxClient>();
	private currentTabId: PageId | undefined;
	stopped: string | undefined;

	constructor(
		private readonly driver: BrowserDriver,
		private readonly browser: WorkspaceBrowser,
		private readonly caller: DriverCaller,
		private readonly gate: () => string | undefined,
		/** The run itself is on a page nothing is kept of (`Doing.unkept`). */
		private readonly unkept: () => void,
	) {
		const tabs = browser.tabs();
		let current: BrowserTab | undefined;
		try {
			current = tabs.length === 0 ? undefined : driver.target(undefined);
		} catch {
			current = undefined;
		}
		this.currentTabId = current?.id;
	}

	tabs(): readonly ScriptTab[] {
		// Listing loads nothing: a tab not loaded yet is listed as it was
		// kept, and loaded once the script uses its page (`client`).
		return this.browser.tabs().map((tab) => ({
			id: tab.id,
			url: pageOf(tab).url,
			incognito: !keeps(tab.container),
		}));
	}

	current(): PageId | undefined {
		return this.currentTabId;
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
			throw new Refusal(
				"そのページは閉じている。開いているページは browser.tabs() で見る。",
			);
		return tab;
	}

	private async client(tab: BrowserTab): Promise<MuxClient> {
		let client = this.clients.get(tab.id);
		if (client === undefined) {
			await this.driver.prepare(tab, false);
			client = tab.mux.open(
				(method, params, cdpSession) => {
					for (const waiter of [...(this.events.get(tab.id) ?? [])])
						waiter(method, params, cdpSession);
				},
				{ gate: this.gate },
			);
			this.clients.set(tab.id, client);
		}
		return client;
	}

	private readonly events = new Map<PageId, Set<DebuggerEventListener>>();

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
		const listener: DebuggerEventListener = (method, params, cdpSession) => {
			loads.hear(method, params, cdpSession);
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
					reject(new Refusal(timedOut(what, timeout)));
				}, timeout);
				check();
			});
		return { loaded, cancel };
	}

	/**
	 * One call of the script's, its answer or failure masked before the script sees it
	 * (`docs/secrets.md`, "Masking"): a script can transform what it reads
	 * (a field's value, the page's text) before it returns it, so the mask
	 * comes first, here.
	 */
	async call(op: string, args: Record<string, unknown>): Promise<unknown> {
		try {
			return handedOut.masked(await this.perform(op, args));
		} catch (failure: unknown) {
			throw handedOut.masked(failure);
		}
	}

	private async perform(
		op: string,
		args: Record<string, unknown>,
	): Promise<unknown> {
		this.running();
		const wanted = askedOf(op, args);
		if (wanted.op === "tabs") return null;
		if (wanted.op === "sleep") {
			const ms = clamp(Number(wanted.args.ms) || 0, 0, SCRIPT_MAX_TIMEOUT_MS);
			await later(ms);
			return null;
		}
		const asked = actOf(wanted);
		return act(
			this.browser,
			{ agentId: this.caller.agentId, road: "script", ...asked },
			async (doing) => {
				// Stopped while it waited for the person: nothing more is done.
				this.running();
				if (wanted.op === "newTab") {
					const { url, incognito, container } = wanted.args;
					const tab = await this.browser.openTab(String(url), {
						disposition: "foreground",
						incognito: incognito === true,
						...(typeof container === "string" ? { named: container } : {}),
						unkept: () => {
							doing.unkept();
							this.unkept();
						},
					});
					doing.on(tab);
					if (!keeps(tab.container))
						doing.about(tab, containerWords(tab.container));
					return {
						id: tab.id,
						url: tab.contents.getURL(),
						incognito: !keeps(tab.container),
					};
				}
				if (wanted.op === "cookies") return this.cookies(wanted.args.urls);
				const tab = this.tab(wanted.args.page);
				if (!keeps(tab.container)) this.unkept();
				if (asked.quiet === true) doing.about(tab);
				else doing.on(tab);
				return this.pageCall(wanted, tab, await this.client(tab));
			},
		);
	}

	/** Nothing more is done for a run that has ended or was stopped. */
	private running(): void {
		if (this.stopped !== undefined) throw new Refusal(this.stopped);
	}

	private async cookies(asked: unknown): Promise<unknown> {
		const urls: readonly unknown[] = listIn(asked);
		const all = await this.browser.cookies();
		const hosts = urls.map((one) => {
			try {
				return new URL(String(one)).hostname;
			} catch {
				return String(one);
			}
		});
		return (
			all
				.filter(
					(cookie) =>
						hosts.length === 0 ||
						hosts.some((host) => {
							const domain = cookieHost(cookie.domain);
							return host === domain || host.endsWith(`.${domain}`);
						}),
				)
				// Playwright names Chromium's default where the site named none.
				.map((cookie) => ({ sameSite: "Lax", ...outsideCookie(cookie) }))
		);
	}

	/** One call on a page, held to what a page DevHub filled a secret into gives (`filledPage.ts`). */
	private async pageCall(
		asked: AskedOfPage,
		tab: BrowserTab,
		client: MuxClient,
	): Promise<unknown> {
		const { guard } = tab.mux;
		const fills = guard.fills();
		const held = callRefusal(
			asked.op === "locator"
				? `locator.${actionOf(asked.args.action)}`
				: asked.op,
		);
		if (held !== undefined && guard.locked())
			throw new NotAllowed(`${held}${guard.where()}`);
		const answer = await this.pageOp(asked, tab, client);
		// A secret was filled in while it was under way.
		if (held !== undefined && guard.filledSince(fills))
			throw new NotAllowed(held);
		return answer;
	}

	private async pageOp(
		asked: AskedOfPage,
		tab: BrowserTab,
		client: MuxClient,
	): Promise<unknown> {
		switch (asked.op) {
			case "url":
				return tab.contents.getURL();
			case "title":
				return tab.contents.getTitle();
			case "goto":
			case "reload": {
				const { op, args } = asked;
				const timeout = waitOf(args.timeout);
				const until = String(args.waitUntil ?? "load");
				if (!["load", "domcontentloaded", "commit"].includes(until))
					throw new Refusal(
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
					if (asked.op === "goto") {
						loaderId = await goTo(
							client,
							String(asked.args.url),
							"page.goto: ",
						);
						// A move within the document is done; no document loads.
						if (loaderId === undefined) return null;
					} else await reload(client);
					await waiting?.loaded(loaderId);
				} finally {
					waiting?.cancel();
				}
				return null;
			}
			case "loadState": {
				const timeout = waitOf(asked.args.timeout);
				const state = String(asked.args.state ?? "load");
				if (state !== "load" && state !== "domcontentloaded")
					throw new Refusal(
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
						throw new Refusal(
							timedOut(
								"page.waitForLoadState",
								timeout,
								` (the page is ${String(ready)})`,
							),
						);
					await later(50);
					this.running();
				}
			}
			case "content":
				return this.value(
					client,
					"(document.doctype ? new XMLSerializer().serializeToString(document.doctype) : '') + document.documentElement.outerHTML",
				);
			case "ariaSnapshot":
				return pageSnapshot(client, tab.mux.guard);
			case "evaluate": {
				const { expression, isFunction, arg, hasArg } = asked.args;
				const code = String(expression);
				const value = await evaluate(
					tab,
					client,
					{
						kind: "expression",
						expression:
							isFunction === true
								? `(${code})(${hasArg === true ? JSON.stringify(arg) : ""})`
								: code,
					},
					"page.evaluate: ",
				);
				return value ?? null;
			}
			case "screenshot": {
				const { type, fullPage, path } = asked.args;
				const data = await capture(tab, client, {
					type: type === "jpeg" ? "jpeg" : "png",
					fullPage: fullPage === true,
				});
				if (typeof path === "string") {
					if (!this.caller.local)
						throw new Refusal(
							"page.screenshot({ path }) は DevHub のあるマシンに書くが、あなたはホストで動いている。path を省き、返る base64 を使う。",
						);
					writeAgentFile(
						resolve(this.caller.cwd, path),
						Buffer.from(data, "base64"),
						this.caller.folder,
					);
				}
				return data;
			}
			case "bringToFront": {
				this.browser.activate(tab.id);
				await this.driver.prepare(tab, true);
				this.currentTabId = tab.id;
				return null;
			}
			case "close": {
				this.clients.get(tab.id)?.close();
				this.clients.delete(tab.id);
				this.browser.closeTab(tab.id);
				return null;
			}
			case "fillLogin": {
				const { user, otp } = asked.args;
				const outcome = await fillLogin(
					this.driver.fillContext(tab, this.caller, "script"),
					{
						...(typeof user === "string" ? { user } : {}),
						otp: otp === true,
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
			}
			case "locator": {
				const { action, steps, description, args } = asked.args;
				return this.locator(
					tab,
					client,
					{
						action: actionOf(action),
						args: (args ?? {}) as object,
					} as AskedOfLocator,
					(steps as LocatorStep[] | undefined) ?? [],
					String(description ?? "locator"),
				);
			}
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
		tab: BrowserTab,
		client: MuxClient,
		asked: readonly LocatorStep[],
	): Promise<Resolved> {
		const steps = tab.mux.guard.locked() ? wholeSteps(asked) : ok(asked);
		if (steps.kind === "refused") throw new NotAllowed(steps.refusal);
		for (const step of steps.value)
			if (step.kind === "css" && ENGINE.test(step.selector ?? ""))
				throw new Refusal(
					`${JSON.stringify(step.selector)}: DevHub のブラウザの locator() は CSS だけを取る。ほかの探し方は getByRole・getByText・getByLabel。`,
				);
		const result = (await client.send("Runtime.evaluate", {
			expression: `(${RESOLVE})(${JSON.stringify(steps.value)})`,
			objectGroup: GROUP,
		})) as EvaluateResult & { result: { objectId?: string } };
		if (
			result.exceptionDetails !== undefined ||
			result.result.objectId === undefined
		)
			throw new Refusal(
				`locator を解決できなかった: ${programSaid(thrownWords(result.exceptionDetails, "答えなし"))}`,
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
			throw new Refusal(programSaid(thrownWords(result.exceptionDetails)));
		return result.result.value;
	}

	/** The one element a locator matches, or why not: none, or more than one. */
	private async only(
		tab: BrowserTab,
		client: MuxClient,
		steps: readonly LocatorStep[],
		description: string,
		action: string,
	): Promise<{ arrayId: string; node: number }> {
		const { arrayId, count } = await this.resolve(tab, client, steps);
		if (count === 0)
			throw new Refusal(
				`locator.${action}: いま ${description} に一致する要素がない。DevHub のブラウザは要素が現れるのを待たない。ページがまだ準備中なら、先に await ${description}.waitFor() する。${tab.mux.guard.locked() ? WHOLE_NAMES : ""}`,
			);
		if (count > 1)
			throw new Refusal(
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
		asked: AskedOfLocator,
		steps: readonly LocatorStep[],
		description: string,
	): Promise<unknown> {
		const { action } = asked;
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
		switch (asked.action) {
			case "count":
				return (await this.resolve(tab, client, steps)).count;
			case "isVisible": {
				const { arrayId, count } = await this.resolve(tab, client, steps);
				if (count === 0) return false;
				if (count > 1)
					throw new Refusal(
						`locator.isVisible: strict mode violation: ${description} resolved to ${String(count)} elements.`,
					);
				return first(arrayId, VISIBLE);
			}
			case "textContent":
			case "innerText":
			case "inputValue":
			case "getAttribute":
			case "isChecked": {
				const { arrayId } = await this.only(
					tab,
					client,
					steps,
					description,
					action,
				);
				const body =
					action === "textContent"
						? "return el.textContent;"
						: action === "innerText"
							? "return el.innerText;"
							: action === "inputValue"
								? "if (!('value' in el)) throw new Error('<input>・<textarea>・<select> 要素ではない'); return el.value;"
								: action === "getAttribute"
									? "return el.getAttribute(a[0]);"
									: `const checked = (${CHECKED})(el); if (checked === null) throw new Error('チェックボックスでもラジオボタンでもない'); return checked;`;
				return first(
					arrayId,
					body,
					asked.action === "getAttribute" ? [asked.args.name] : [],
				);
			}
			case "waitFor": {
				const state = String(asked.args.state ?? "visible");
				if (!["visible", "hidden", "attached", "detached"].includes(state))
					throw new Refusal(
						`locator.waitFor: state ${JSON.stringify(state)} は visible・hidden・attached・detached のどれでもない。`,
					);
				const timeout = waitOf(asked.args.timeout);
				const deadline = Date.now() + timeout;
				for (;;) {
					// Nothing is asked of a page a secret was filled into: it is
					// waited out first.
					if (tab.mux.guard.locked()) {
						if (Date.now() >= deadline)
							throw new NotAllowed(
								`${timedOut("locator.waitFor", timeout)} ${waitedOut(description)}`,
							);
						await later(100);
						this.running();
						continue;
					}
					const { arrayId, count } = await this.resolve(tab, client, steps);
					if (count > 1 && (state === "visible" || state === "attached"))
						throw new Refusal(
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
						throw new Refusal(
							timedOut(
								"locator.waitFor",
								timeout,
								` waiting for ${description} to be ${state}`,
							),
						);
					await later(100);
					this.running();
				}
			}
			case "click":
			case "hover": {
				const { node } = await this.only(
					tab,
					client,
					steps,
					description,
					action,
				);
				if (asked.action === "hover") {
					await hoverElement(client, node, description);
					return null;
				}
				const { button, clickCount, modifiers } = asked.args;
				await clickElement(client, node, description, {
					button: String(button ?? "left"),
					count: Math.max(1, Number(clickCount ?? 1)),
					modifiers: ((modifiers as string[] | undefined) ?? []).reduce(
						(bits, one) => bits | (MODIFIERS[one] ?? 0),
						0,
					),
				});
				return null;
			}
			case "fill":
			case "type":
			case "press": {
				const text = String(
					(asked.action === "fill"
						? asked.args.value
						: asked.action === "type"
							? asked.args.text
							: asked.args.key) ?? "",
				);
				const { arrayId, node } = await this.only(
					tab,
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
						throw new Refusal(
							`locator.fill: ${description} は <input>・<textarea>・[contenteditable] 要素ではない。`,
						);
					await fillElement(client, node, `locator.fill: ${description}`, text);
				} else if (action === "type") await typeKeys(client, node, text);
				else {
					await client.send("DOM.focus", { backendNodeId: node });
					await pressKey(client, text);
				}
				return null;
			}
			case "check": {
				const { node } = await this.only(
					tab,
					client,
					steps,
					description,
					"check",
				);
				await setChecked(
					client,
					node,
					`locator.check: ${description}`,
					asked.args.checked !== false,
				);
				return null;
			}
			case "selectOption": {
				const { node } = await this.only(
					tab,
					client,
					steps,
					description,
					"selectOption",
				);
				return chooseOptions(
					client,
					node,
					`locator.selectOption: ${description}`,
					asked.args.values as readonly WantedOption[],
				);
			}
		}
	}
}

const VISIBLE =
	"const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.visibility !== 'collapse';";

/** A script names one more: `ControlOrMeta`, the Mac's Command. */
const MODIFIERS: Readonly<Record<string, number>> = {
	...MODIFIER_BITS,
	ControlOrMeta: MODIFIER_BITS.Meta,
};

/** Every operation there is, for one the script made up to be told from them. */
const OPERATIONS: Readonly<Record<ScriptOperation, true>> = {
	tabs: true,
	sleep: true,
	newTab: true,
	cookies: true,
	url: true,
	title: true,
	goto: true,
	reload: true,
	loadState: true,
	content: true,
	ariaSnapshot: true,
	evaluate: true,
	screenshot: true,
	bringToFront: true,
	close: true,
	fillLogin: true,
	locator: true,
};

/** What each action of a locator does to the page: it acts on it, or reads it. */
const LOCATOR_ACTIONS: Readonly<Record<LocatorAction, "acts" | "reads">> = {
	count: "reads",
	click: "acts",
	hover: "acts",
	fill: "acts",
	type: "acts",
	press: "acts",
	check: "acts",
	selectOption: "acts",
	textContent: "reads",
	innerText: "reads",
	inputValue: "reads",
	getAttribute: "reads",
	isVisible: "reads",
	isChecked: "reads",
	waitFor: "reads",
};

/** What the script asks for, by its name; one there is none of is refused. */
function askedOf(
	op: string,
	args: Record<string, unknown>,
): AskedOfRun | AskedOfPage {
	if (!Object.hasOwn(OPERATIONS, op))
		throw new Refusal(`${op} は DevHub のブラウザでは使えない。`);
	return { op, args } as AskedOfRun | AskedOfPage;
}

function actionOf(said: unknown): LocatorAction {
	if (typeof said !== "string" || !Object.hasOwn(LOCATOR_ACTIONS, said))
		throw new Refusal(
			`locator.${String(said)} は DevHub のブラウザでは使えない。`,
		);
	return said as LocatorAction;
}

/** How long a call waits, by the `timeout` it was given. */
const waitOf = (timeout: unknown): number =>
	clamp(Number(timeout ?? WAIT_MS) || 0, 0, SCRIPT_MAX_TIMEOUT_MS);

/** What each call of a script's is: the reads need no turn, and are logged only when nothing came of them. */
function actOf(
	asked: AskedOfRun | AskedOfPage,
): Omit<AgentAct, "agentId" | "road"> {
	switch (asked.op) {
		case "goto":
		case "newTab":
			return {
				action: asked.op,
				target: String(asked.args.url),
				person: "waits",
			};
		case "reload":
		case "evaluate":
		case "screenshot":
		case "bringToFront":
		case "close":
			return { action: asked.op, person: "waits" };
		case "fillLogin":
			return { action: "fill-login", person: "waits" };
		case "cookies":
			return { action: asked.op, person: "goes on" };
		case "locator": {
			const does = actionOf(asked.args.action);
			const on = {
				action: does,
				args: (asked.args.args ?? {}) as object,
			} as AskedOfLocator;
			const typed =
				on.action === "fill"
					? on.args.value
					: on.action === "type"
						? on.args.text
						: undefined;
			return {
				action: `locator.${on.action === "check" && on.args.checked === false ? "uncheck" : does}`,
				target: String(asked.args.description ?? "locator"),
				...(does === "fill" || does === "type"
					? { textLength: String(typed ?? "").length }
					: {}),
				...(LOCATOR_ACTIONS[does] === "acts"
					? { person: "waits" }
					: { person: "goes on", quiet: true }),
			};
		}
		case "tabs":
		case "sleep":
		case "url":
		case "title":
		case "loadState":
		case "content":
		case "ariaSnapshot":
			return { action: asked.op, person: "goes on", quiet: true };
	}
}
/** A failed run: the CLI exits non-zero with this. */
export class ScriptFailed extends Refusal {}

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
	unkept: () => void,
): Promise<DriverAnswer> {
	if (command.source === undefined)
		throw new Refusal(
			`${command.filename} を読めなかったため、動かすスクリプトがない。`,
		);
	const gate = () => browser.control.offReason();
	const host = new ScriptHost(driver, browser, caller, gate, unkept);
	const run = startScript(
		command.source,
		command.filename,
		host,
		clamp(command.timeoutMs, 1, SCRIPT_MAX_TIMEOUT_MS),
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
			: `\n\n${answerPart("Console", outcome.logs.join("\n"))}`;
	if (!outcome.ok) {
		throw new ScriptFailed(
			programSaid(
				`${outcome.message ?? "スクリプトが失敗した"}${
					outcome.stack === undefined ? "" : `\n${scriptStack(outcome.stack)}`
				}${consoleText}`,
			),
		);
	}
	const value =
		outcome.value === undefined
			? undefined
			: (JSON.parse(outcome.value) as unknown);
	return {
		message: resultPart(`${resultShown(value)}${consoleText}`),
		data: { result: value ?? null, console: outcome.logs },
	};
}

/** A stack's frames in the script, not DevHub's API around it. */
function scriptStack(stack: string): string {
	return stack
		.split("\n")
		.filter(
			(line) => !line.includes("devhub-app://") && !line.includes("node:"),
		)
		.join("\n");
}

function offMessage(browser: WorkspaceBrowser): string {
	return (
		browser.control.offReason() ??
		"このエージェントにはブラウザが許可されていない。"
	);
}
