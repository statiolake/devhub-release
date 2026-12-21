/**
 * What an Agent has done to a tab's document, for the fill of a secret
 * (`docs/secrets.md`, "Logins in the browser"): one per tab, on its
 * `DebuggerMux`, so both roads (the CLI's verbs and a CDP connection) and
 * every Agent meet the same facts.
 *
 * **Touched.** A secret written into a page an Agent has already scripted
 * could be copied anywhere by that script, so a document is _touched_ once
 * an Agent has, in it: evaluated or called a function (`Runtime.evaluate`,
 * `callFunctionOn`, `compileScript`/`runScript`, `Debugger.evaluateOnCallFrame`,
 * `browser evaluate`, a script's `page.evaluate`), changed the DOM through a
 * `DOM.*` setter, added a script for new documents
 * (`Page.addScriptToEvaluateOnNewDocument`, which touches every later
 * document of the tab until it is removed) or intercepted requests
 * (`Fetch.enable`, likewise until `Fetch.disable`). Either also touches the
 * document it was turned on in, and each document that starts while it is
 * on, for good: turning it off cleans only the documents after. A fill into a touched
 * document is refused (`touchedRefusal`). The scripts and interception that
 * outlive a document are DevHub's to remove (`lasting`) before a new
 * document counts as clean.
 *
 * Only what an Agent names is heard here (`agentCommand`): DevHub's own
 * fixed verbs (a snapshot, a click, `type`'s select-all) call functions in
 * the page too, and touch nothing.
 *
 * **Locked.** From a fill until the document goes (a main-frame navigation
 * to a new document, or the tab closing), every command an Agent names is
 * refused (`lockedRefusal`): its free JavaScript and raw CDP. DevHub's fixed
 * verbs still work. The fields filled are kept, for the screenshot rule
 * (a filled field shown as text cannot be masked in an image).
 *
 * The document is counted by the main frame's `Page.frameNavigated`, so the
 * mux keeps the Page domain on once an Agent's command or a fill has been
 * heard (`DebuggerMux.watchDocuments`). A navigation that was not heard
 * keeps the document as it was: stricter, never looser.
 *
 * Pure: no import.
 */

/** Methods whose sending touches the document. */
const TOUCHING: ReadonlySet<string> = new Set([
	"Runtime.evaluate",
	"Runtime.callFunctionOn",
	"Runtime.compileScript",
	"Runtime.runScript",
	"Debugger.evaluateOnCallFrame",
	"Debugger.setScriptSource",
	"Debugger.setVariableValue",
	// A breakpoint's condition is the Agent's JavaScript, run in the page.
	"Debugger.setBreakpoint",
	"Debugger.setBreakpointByUrl",
	"Debugger.setBreakpointOnFunctionCall",
	"Page.setDocumentContent",
	"Network.setRequestInterception",
	"DOM.setAttributeValue",
	"DOM.setAttributesAsText",
	"DOM.removeAttribute",
	"DOM.setNodeValue",
	"DOM.setNodeName",
	"DOM.setOuterHTML",
	"DOM.removeNode",
	"DOM.moveTo",
	"DOM.copyTo",
	"DOM.undo",
	"DOM.redo",
	"DOM.setFileInputFiles",
]);

/** What touched a document: the method (or verb) and when. */
export interface Touch {
	readonly what: string;
	readonly at: number;
}

/** A command refused on a locked page: said to the Agent as is. */
export class LockedPage extends Error {
	constructor() {
		super(lockedRefusal());
		this.name = "LockedPage";
	}
}

export function lockedRefusal(): string {
	return "このタブにはシークレットを入力したため、このページが変わるまで evaluate と CDP の直接の命令は使えません。snapshot、click、type、take-screenshot は使えます (入力した欄がパスワードとして伏せられている間)。別のページに移る (devhub --tell browser navigate <url>) か、ページが自分で移ると、また使えます。";
}

/** `14:02`, as a refusal says when. */
function clock(at: number): string {
	const time = new Date(at);
	return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
}

/**
 * Why a fill is refused in a touched document, and how it becomes clean.
 * `removed`: DevHub has just removed the tab's lasting scripts or
 * interception, so a reload is clean.
 */
export function touchedRefusal(
	touch: Touch,
	verb: string,
	removed: readonly string[],
): string {
	const what =
		touch.what === "Page.addScriptToEvaluateOnNewDocument"
			? "新しいページで動くスクリプトを入れた"
			: touch.what === "Fetch.enable"
				? "リクエストを横取りする設定をした"
				: touch.what.startsWith("DOM.")
					? "DOM を書き換えた"
					: "スクリプトを実行した";
	const cleared =
		removed.length === 0
			? ""
			: ` DevHub はエージェントが入れたもの (${removed.join("、")}) をこのタブから外しました。`;
	return `このページではエージェントが${what}ため (${touch.what}, ${clock(touch.at)})、${verb === "fill-secret" ? "シークレット" : "ログイン情報"}を入力しません (入力した値をそのスクリプトに読まれないため)。${cleared}\`devhub --tell browser navigate <url>\` で読み込み直してから、evaluate も CDP も使わずに、もう一度 ${verb} してください。`;
}

export class DocumentGuard {
	/** The main frame's documents, counted. */
	#document = 0;
	/** What touched this document first. */
	#touch: Touch | undefined;
	/** Agent scripts for new documents, by identifier: they touch every document. */
	readonly #newDocumentScripts = new Map<string, Touch>();
	/** An Agent's request interception, on until `Fetch.disable`. */
	#fetch: Touch | undefined;
	/** This document's fields DevHub filled a secret into; undefined: not locked. */
	#filled: number[] | undefined;
	readonly #now: () => number;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	/** Every event of the page's own session, as the mux hears it. */
	hear(
		method: string,
		params: Readonly<Record<string, unknown>>,
		sessionId: string | undefined,
	): void {
		if (method !== "Page.frameNavigated") return;
		if (sessionId !== undefined && sessionId !== "") return;
		const frame = params["frame"] as { parentId?: string } | undefined;
		if (frame === undefined || frame.parentId !== undefined) return;
		this.#document += 1;
		// A script for new documents, or interception, still on has acted on
		// this one too.
		this.#touch = this.#lasting();
		this.#filled = undefined;
	}

	/** The document now, by count: a fill checks it has not changed while the person was asked. */
	document(): number {
		return this.#document;
	}

	/**
	 * A command an Agent names, about to go (`browser evaluate`, a script's
	 * `page.evaluate`, every command of a CDP connection): refused while the
	 * page is locked (`LockedPage`); a touching one is remembered.
	 */
	agentCommand(
		method: string,
		params: Readonly<Record<string, unknown>> = {},
	): void {
		if (this.#filled !== undefined) throw new LockedPage();
		const at = this.#now();
		if (method === "Fetch.disable") {
			this.#fetch = undefined;
			return;
		}
		if (method === "Fetch.enable") {
			this.#fetch ??= { what: method, at };
			// What it rewrites may be this document's: turned off, it stays touched.
			this.#touch ??= this.#fetch;
			return;
		}
		if (method === "Page.addScriptToEvaluateOnNewDocument") {
			// Kept by its identifier once answered (`agentAnswered`); removed
			// before the next document, it has still been the Agent's here.
			this.#touch ??= { what: method, at };
			return;
		}
		if (method === "Page.removeScriptToEvaluateOnNewDocument") {
			const id = params["identifier"];
			if (typeof id === "string") this.#newDocumentScripts.delete(id);
			return;
		}
		if (TOUCHING.has(method)) this.#touch ??= { what: method, at };
	}

	/** An Agent's command answered: a new-document script is kept by its identifier. */
	agentAnswered(method: string, answer: unknown): void {
		if (method !== "Page.addScriptToEvaluateOnNewDocument") return;
		const id = (answer as { identifier?: unknown } | null)?.identifier;
		if (typeof id === "string")
			this.#newDocumentScripts.set(id, { what: method, at: this.#now() });
	}

	/** A touch that outlives documents, still on. */
	#lasting(): Touch | undefined {
		return this.#newDocumentScripts.values().next().value ?? this.#fetch;
	}

	/** What touched this document, if anything: a lasting touch first. */
	touched(): Touch | undefined {
		return this.#lasting() ?? this.#touch;
	}

	/**
	 * What outlives a document (an Agent's new-document scripts, its
	 * interception), taken off the guard for DevHub to remove from the page:
	 * after that, the next document is clean. This one stays touched: what
	 * they did here is done.
	 */
	takeLasting(): {
		readonly scripts: readonly string[];
		readonly fetch: boolean;
	} {
		const scripts = [...this.#newDocumentScripts.keys()];
		const fetch = this.#fetch !== undefined;
		this.#newDocumentScripts.clear();
		this.#fetch = undefined;
		return { scripts, fetch };
	}

	/** A secret was filled into `fields` of this document: locked until it goes. */
	lock(fields: readonly number[]): void {
		this.#filled = [...(this.#filled ?? []), ...fields];
	}

	locked(): boolean {
		return this.#filled !== undefined;
	}

	/** The fields of this document DevHub filled a secret into. */
	filled(): readonly number[] {
		return this.#filled ?? [];
	}
}
