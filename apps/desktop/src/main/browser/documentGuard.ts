/**
 * What an Agent has done to a tab's document, for the fill of a secret
 * (`docs/secrets.md`, "Logins in the browser"): one per tab, on its
 * `DebuggerMux`, so both roads (the CLI's verbs and a CDP connection) and
 * every Agent meet the same facts.
 *
 * **Touched.** A secret written into a page an Agent has a hand in could be
 * copied anywhere from there, so a fill goes unasked only into a document
 * nothing of an Agent's is in, of a site it left nothing with. What each command does to a document is a table
 * (`pageMethods.ts`, `MethodEffect`); one nobody has read counts as writing. A
 * document is _touched_, and a fill into it refused (`touchedRefusal`):
 *
 * - by a command that writes to it, until it goes;
 * - by one that stays on in the tab (`STAYS_ON`), and so is each document
 *   that starts while it is on, for good: turning it off cleans only the
 *   documents after. A refused fill takes it off, so that a reload is clean;
 *   A script for new documents with nothing in it runs nothing, and is none
 *   of these (Playwright makes its own world by one, in every page).
 *
 * **The site.** Whatever touches a document may have left something with its
 * site that its next documents are made from: a service worker, a cache one
 * serves from, a cookie, storage the site turns into markup. No reload takes
 * that away, and nothing says whether it is there. So the site of every
 * document an Agent touched is remembered (`SiteTouches`), for every tab of
 * the profile, as long as the profile keeps what sites store. A clean document
 * of such a site is not refused: the person is asked at each fill
 * (`DocumentTouch.asks`; `loginFill.ts`).
 *
 * **The group.** A page that opened another, or was opened by it, may hold the
 * other's window and read its document. So both questions, whether a document
 * is clean and whether it is locked, are asked of a tab's whole group
 * (`PageGroup`): the tab, its opener, and all opened from any of them, as long
 * as each is there. What touched a document may have reached into the others',
 * so as that document goes, its touch is handed to theirs. A refused fill
 * says which tab stands in the way; a page opened by its address in a tab of
 * its own is in no group but its own.
 *
 * Only what an Agent names is heard here (`agentCommand`): DevHub's own
 * fixed verbs (a snapshot, a click, `type`'s select-all) call functions in
 * the page too, and touch nothing.
 *
 * **Locked.** From a fill until the document goes (a main-frame navigation
 * to a new document, or the tab closing), every command an Agent names is
 * refused (`lockedRefusal`): its free JavaScript and raw CDP. DevHub's fixed
 * verbs still work, and give nothing of the fields either (`filledPage.ts`).
 * The fields filled are kept, for the screenshot rule (a filled field shown as text cannot be masked in an image). And no client
 * is told what the page says meanwhile (`told`): only that a document, a
 * frame or a target went or came (`TOLD_WHILE_LOCKED`), whatever it had
 * turned on before. What is held back is dropped, not told later; a command
 * sent before the fill and answered after it answers nothing (`fills`).
 *
 * The document is counted by the main frame's `Page.frameNavigated`, so the
 * mux keeps the Page domain on once an Agent's command or a fill has been
 * heard (`DebuggerMux.watchDocuments`). A navigation that was not heard
 * keeps the document as it was: stricter, never looser.
 *
 * Pure, but for what it takes off a tab (`takeOff`), through that tab's mux.
 */

import { sameJson } from "../../model/jsonValue.js";
import type { BrowserTabId } from "../../model/browserTabId.js";
import { isRecord } from "../../model/record.js";
import { type MethodEffect, effectOf } from "./pageMethods.js";
import {
	CERTIFICATES_KEPT,
	NotAllowed,
	REFUSED_ON_FILLED,
	WORKS_ON_FILLED,
} from "./policy.js";
import { recordedTime, timeOfDay } from "../../model/clockTime.js";
import { EVERY_SITE, siteOf } from "../../model/site.js";
import { failureText } from "../../model/failure.js";
import { type NavigatedFrame, isMainFrame } from "./pageLog.js";
import { cookieHost } from "./cookieShapes.js";
import { ASKED_VALUES } from "../secrets/credentials.js";

/** What makes a page a secret was filled into whole again. */
export const UNLOCKED_BY =
	"別のページに移る (devhub --tell browser navigate <url>) か、フォームを送るなどしてページが変わると、また使えます。";

/** Something an Agent left on in a tab: what it is called, and what takes it off. */
interface StaysOn {
	/** What the Agent did, to go before 「ため」. */
	readonly did: string;
	/** What DevHub takes off. */
	readonly thing: string;
	readonly ends: End;
}

/** The commands that take off what stays on. */
export type EndMethod =
	| "Page.removeScriptToEvaluateOnNewDocument"
	| "Page.setBypassCSP"
	| "Fetch.disable"
	| "Security.setIgnoreCertificateErrors"
	| "Runtime.removeBinding"
	| "Debugger.disable"
	| "Network.setExtraHTTPHeaders"
	| "Network.setBlockedURLs"
	| "Network.emulateNetworkConditionsByRule"
	| "Emulation.setUserAgentOverride"
	| "Emulation.setNavigatorOverrides"
	| "Emulation.setScriptExecutionDisabled"
	| "Emulation.setDocumentCookieDisabled"
	| "WebAuthn.disable";

interface End {
	readonly method: EndMethod;
	readonly params: Readonly<Record<string, unknown>>;
}

/**
 * Whether what refused to come off is off all the same. A script taken off as
 * one page comes in place of another is gone from both, and Chromium answers
 * that it is not found, then and every time after.
 */
function isGone(method: EndMethod, error: unknown): boolean {
	return (
		method === "Page.removeScriptToEvaluateOnNewDocument" &&
		failureText(error).includes("Script not found")
	);
}

/** A command, taken off by itself said neutrally or by its counterpart. */
function staysOn(
	did: string,
	thing: string,
	method: EndMethod,
	params: Readonly<Record<string, unknown>> = {},
): () => StaysOn {
	return () => ({ did, thing, ends: { method, params } });
}

const STOPS = staysOn(
	"ページが止まる場所を決めた",
	"ページが止まる場所 (Debugger)",
	"Debugger.disable",
);
const USER_AGENT = staysOn(
	"ユーザーエージェントを変えた",
	"ユーザーエージェントの変更",
	"Emulation.setUserAgentOverride",
	{ userAgent: "" },
);

/**
 * What stays on, by the command that turns it on: all that the table says
 * `lasts`. A script for new documents is taken off by the identifier its
 * answer gives; until then there is nothing to take off.
 */
export const STAYS_ON: Readonly<
	Record<
		string,
		(
			params: Readonly<Record<string, unknown>>,
			answer?: Readonly<Record<string, unknown>>,
		) => StaysOn | undefined
	>
> = {
	"Page.addScriptToEvaluateOnNewDocument": (_params, answer) =>
		typeof answer?.["identifier"] === "string"
			? {
					did: NEW_SCRIPT,
					thing: `新しいページで動くスクリプト ${answer["identifier"]}`,
					ends: {
						method: "Page.removeScriptToEvaluateOnNewDocument",
						params: { identifier: answer["identifier"] },
					},
				}
			: undefined,
	"Runtime.addBinding": (params) => ({
		did: "ページから呼べる関数を足した",
		thing: `ページから呼べる関数 ${String(params["name"])}`,
		ends: { method: "Runtime.removeBinding", params: { name: params["name"] } },
	}),
	"Fetch.enable": staysOn(
		"リクエストを横取りする設定をした",
		"リクエストの横取り (Fetch)",
		"Fetch.disable",
	),
	"Security.setIgnoreCertificateErrors": staysOn(
		"証明書を確かめない設定をした",
		"証明書を確かめない設定",
		"Security.setIgnoreCertificateErrors",
		{ ignore: false },
	),
	"Page.setBypassCSP": staysOn(
		"ページのセキュリティポリシー (CSP) を外した",
		"CSP を外す設定",
		"Page.setBypassCSP",
		{ enabled: false },
	),
	"Network.setExtraHTTPHeaders": staysOn(
		"リクエストのヘッダーを足した",
		"足したヘッダー",
		"Network.setExtraHTTPHeaders",
		{ headers: {} },
	),
	"Network.setBlockedURLs": staysOn(
		"読み込まない URL を決めた",
		"読み込まない URL",
		"Network.setBlockedURLs",
		{ urls: [] },
	),
	"Network.emulateNetworkConditionsByRule": staysOn(
		"URL ごとの通信の条件を決めた",
		"URL ごとの通信の条件",
		"Network.emulateNetworkConditionsByRule",
		{ offline: false, matchedNetworkConditions: [] },
	),
	"Network.setUserAgentOverride": USER_AGENT,
	"Emulation.setUserAgentOverride": USER_AGENT,
	"Emulation.setNavigatorOverrides": staysOn(
		"navigator の値を変えた",
		"navigator の値の変更",
		"Emulation.setNavigatorOverrides",
		{ platform: "" },
	),
	"Emulation.setScriptExecutionDisabled": staysOn(
		"ページのスクリプトを止めた",
		"ページのスクリプトを止める設定",
		"Emulation.setScriptExecutionDisabled",
		{ value: false },
	),
	"Emulation.setDocumentCookieDisabled": staysOn(
		"ページの document.cookie を使えなくした",
		"document.cookie を使えなくする設定",
		"Emulation.setDocumentCookieDisabled",
		{ disabled: false },
	),
	"WebAuthn.enable": staysOn(
		"仮想の認証器を使う設定をした",
		"仮想の認証器 (WebAuthn)",
		"WebAuthn.disable",
	),
	"Debugger.setBreakpoint": STOPS,
	"Debugger.setBreakpointByUrl": STOPS,
	"Debugger.setBreakpointOnFunctionCall": STOPS,
	"Debugger.setInstrumentationBreakpoint": STOPS,
	"Debugger.setPauseOnExceptions": STOPS,
	"Debugger.pause": STOPS,
	"Debugger.pauseOnAsyncCall": STOPS,
	"Debugger.continueToLocation": STOPS,
	"Debugger.stepInto": STOPS,
	"Debugger.stepOut": STOPS,
	"Debugger.stepOver": STOPS,
	"DOMDebugger.setBreakOnCSPViolation": STOPS,
	"DOMDebugger.setDOMBreakpoint": STOPS,
	"DOMDebugger.setEventListenerBreakpoint": STOPS,
	"DOMDebugger.setInstrumentationBreakpoint": STOPS,
	"DOMDebugger.setXHRBreakpoint": STOPS,
};

const NEW_SCRIPT = "新しいページで動くスクリプトを入れた";

/** A command of an Agent's sent to the page and not answered yet: in which of the tab's sessions (`""`: the page's own), and its touch. */
interface UnderWay {
	readonly session: string;
	readonly touch: DocumentTouch;
}

/** One that is on. */
export interface StandingDocument extends StaysOn, UnderWay {}

/** Whether a command, as sent, is what `end` says. */
function isEnd(
	end: End,
	method: string,
	params: Readonly<Record<string, unknown>>,
): boolean {
	return (
		end.method === method &&
		Object.entries(end.params).every(([name, value]) =>
			sameJson(params[name], value),
		)
	);
}

/**
 * A site an Agent touched: its first touch, and the origins of it touched.
 * What is stored is of one origin each, so clearing the site needs them.
 */
export interface TouchedSite extends Pick<DocumentTouch, "what" | "at"> {
	readonly origins: readonly string[];
}

/** Where the touched sites of a kept profile are remembered with it. */
export interface TouchedSites {
	touchedSites(): Readonly<Record<string, TouchedSite>>;
	/** On disk before it returns: a site forgotten would be filled unasked. `undefined`: it was cleared. */
	keepTouchedSite(site: string, touched: TouchedSite | undefined): void;
	/**
	 * When what was remembered was found not to read, if it ever was: any
	 * site may be a touched one since, for as long as the profile is there.
	 */
	touchesUnread(): number | undefined;
	/** All that the profile keeps was cleared: no site is a touched one, and none may be. On disk before it returns. */
	touchesCleared(): void;
}

/** What is said to have touched a site while no record says whether anything did (`TouchedSites.touchesUnread`). */
const UNREAD = "unread";

/**
 * The sites Agents touched a document of, or wrote a cookie or storage of:
 * one record for each browser profile, whose cookies, storage and workers
 * every tab in it shares. It lasts as long as the profile does, a kept one's
 * over restarts (`rememberedIn`), or until the person clears the site's data
 * (`siteData.ts`).
 */
export class SiteTouches {
	readonly #sites = new Map<string, TouchedSite>();
	/** How often each was touched: whether it was again while it was cleared. */
	readonly #times = new Map<string, number>();
	#kept: TouchedSites | undefined;

	/** The profile is kept: what `kept` remembers of it counts, and what comes is kept there. */
	rememberedIn(kept: TouchedSites): void {
		this.#kept = kept;
		for (const [name, touched] of Object.entries(kept.touchedSites())) {
			// Kept under a name that is not a site: it is of the whole site.
			const site = siteOf(name);
			const before = this.#sites.get(site);
			const whole = {
				...(before ?? touched),
				origins: [...new Set([...(before?.origins ?? []), ...touched.origins])],
			};
			if (site === name && before === undefined) this.#sites.set(site, whole);
			else this.#set(site, whole);
			if (site !== name) kept.keepTouchedSite(name, undefined);
		}
	}

	/** `places`: origins, and hosts of cookies. */
	keep(places: Iterable<string>, { what, at }: DocumentTouch): void {
		for (const place of places) {
			const site = siteAt(place);
			if (site === "") continue;
			this.#times.set(site, this.times(site) + 1);
			const before = this.#sites.get(site);
			const origins = new Set(before?.origins);
			if (URL.canParse(place)) origins.add(place);
			if (before !== undefined && origins.size === before.origins.length)
				continue;
			this.#set(site, { what, at, ...before, origins: [...origins] });
		}
	}

	/** The site `place` is of, where an Agent touched it. */
	of(place: string): TouchedSite | undefined {
		return this.#sites.get(siteAt(place));
	}

	/**
	 * What an Agent touched that `place` is under and that is not its site: a
	 * public suffix, whose cookies may reach it. Clearing its site ends none;
	 * clearing every one does.
	 */
	above(place: string): TouchedSite | undefined {
		const labels = siteAt(place).split(".");
		return labels
			.map((_, n) => this.#sites.get(labels.slice(n + 1).join(".")))
			.find((one) => one !== undefined);
	}

	/**
	 * What any site of the profile is taken for once its record did not read.
	 * Clearing a site ends it for none: which of its origins hold something is
	 * not known either. Clearing all of the profile's ends it.
	 */
	unread(): DocumentTouch | undefined {
		const at = this.#kept?.touchesUnread();
		return at === undefined ? undefined : { what: UNREAD, at };
	}

	/** Of `site`, which may be `EVERY_SITE`. */
	times(site: string): number {
		if (site !== EVERY_SITE) return this.#times.get(site) ?? 0;
		return [...this.#times.values()].reduce((sum, one) => sum + one, 0);
	}

	/**
	 * All the site keeps was cleared, or all the profile does (`EVERY_SITE`):
	 * nothing there is an Agent's any more, unless one touched it since it was
	 * touched `times` (false).
	 */
	cleared(site: string, times: number): boolean {
		if (this.times(site) !== times) return false;
		if (site === EVERY_SITE) {
			this.#sites.clear();
			this.#kept?.touchesCleared();
			return true;
		}
		// One kept from before for all that is under a public suffix stands.
		const wider = this.#sites
			.get(site)
			?.origins.some((one) => siteAt(one) !== site);
		if (wider === false) this.#set(site, undefined);
		return true;
	}

	#set(site: string, touched: TouchedSite | undefined): void {
		if (touched === undefined) this.#sites.delete(site);
		else this.#sites.set(site, touched);
		this.#kept?.keepTouchedSite(site, touched);
	}
}

const PROFILES = new WeakMap<object, SiteTouches>();

/**
 * What a command does to the document, as sent: a script for new documents
 * with nothing in it, and turning off what would stay on, leave it as it is.
 */
function effectAsSent(
	method: string,
	params: Readonly<Record<string, unknown>>,
): MethodEffect {
	if (
		method === "Page.addScriptToEvaluateOnNewDocument" &&
		params["source"] === ""
	)
		return "leaves";
	const on = STAYS_ON[method]?.(params);
	return on !== undefined && isEnd(on.ends, method, params)
		? "leaves"
		: effectOf(method);
}

/** The one of `profile` (its Electron session). */
export function siteTouches(profile: object): SiteTouches {
	let touches = PROFILES.get(profile);
	if (touches === undefined) {
		touches = new SiteTouches();
		PROFILES.set(profile, touches);
	}
	return touches;
}

/** A web address's origin; `""`: it has none. */
function originOf(url: unknown): string {
	if (typeof url !== "string") return "";
	// A storage key is an origin, with what partitions it after `^`; a
	// `blob:` is of the origin inside it.
	const at = url.split("^")[0] ?? "";
	const origin = URL.canParse(at) ? new URL(at).origin : "";
	return URL.canParse(origin) ? origin : "";
}

/** The site of an origin, or of a cookie's host. */
export function siteAt(place: string): string {
	return siteOf(URL.canParse(place) ? new URL(place).hostname : place);
}

/** What a command's parameters name: a cookie's host, a storage's origin. */
export function sitesNamed(
	params: Readonly<Record<string, unknown>>,
): readonly string[] {
	return Object.entries(params).flatMap(([name, value]) => {
		if (name === "domain")
			return typeof value === "string" ? [cookieHost(value)] : [];
		if (name === "cookies" || name === "storageId")
			return (Array.isArray(value) ? value : [value]).flatMap((one) =>
				isRecord(one) ? sitesNamed(one as Record<string, unknown>) : [],
			);
		return /^(?:url|origin|securityOrigin|storageKey)$/u.test(name)
			? [originOf(value)]
			: [];
	});
}

/** The page a guard is of. */
export interface GuardedPage {
	url(): string;
	/** The sites of its profile an Agent touched. */
	readonly sites: SiteTouches;
	/** The origins of its documents, its frames' too. */
	origins(): readonly string[];
	/** The hosts its profile has cookies of. */
	cookieHosts(): Promise<readonly string[]>;
	/** Whether its certificates may go unchecked (`mayIgnoreCertificates`). */
	readonly certificates: boolean;
}

/**
 * What a client is told while the page is locked: that a document, a frame, a
 * script's context or a target went or came, by its ids, which is what a
 * client needs to go on with the next document. An event that is not here is
 * not told: it may carry what the page holds (a request's body or address,
 * the console, the DOM, a frame of the picture, a dialog's text). The main
 * frame's `Page.frameNavigated` is told as ever (`isNewDocument`): it ends the
 * lock itself, or is of a tab of the group beside the filled one.
 */
const TOLD_WHILE_LOCKED: ReadonlySet<string> = new Set([
	"Runtime.executionContextCreated",
	"Runtime.executionContextDestroyed",
	"Runtime.executionContextsCleared",
	"Page.frameDetached",
	"Page.frameStartedLoading",
	"Page.frameStoppedLoading",
	"Page.lifecycleEvent",
	"Page.domContentEventFired",
	"Page.loadEventFired",
	"Inspector.targetCrashed",
	"Target.detachedFromTarget",
]);

/** The main frame shows a new document. */
function isNewDocument(
	method: string,
	params: Readonly<Record<string, unknown>>,
): boolean {
	return (
		method === "Page.frameNavigated" &&
		isMainFrame(params["frame"] as NavigatedFrame | undefined)
	);
}

/** What touched a document: the method (or verb) and when. */
export interface DocumentTouch {
	readonly what: string;
	readonly at: number;
	/**
	 * It is not known to be in the document, and no reload shows that it is
	 * not: the person is asked at the fill, which is not refused.
	 */
	readonly asks?: true;
	/**
	 * Clearing whose data ends it, where that is what is asked about: the site
	 * touched, or `EVERY_SITE`, where any may be (`SiteTouches.unread`).
	 */
	readonly clears?: string;
	/** The other tab of the group whose document it touched, by id. */
	readonly tab?: BrowserTabId;
	/** It was in a page beside this one, gone now, that may have reached this one. */
	readonly beside?: true;
}

/** A command refused on a locked page: said to the Agent as is. */
export class LockedPage extends NotAllowed {
	/** `where`: `DocumentGuard.where`. */
	constructor(where = "") {
		super(`${lockedRefusal()}${where}`);
		this.name = "LockedPage";
	}
}

export function lockedRefusal(): string {
	return `このタブにはシークレットを入力したため、このページが変わるまで ${REFUSED_ON_FILLED}は使えません。${WORKS_ON_FILLED} は使えます (snapshot は欄の値を伏せ、take-screenshot は入力した値が画面に見えていないときだけ)。${UNLOCKED_BY}`;
}

/** What the Agent did, to go before 「ため」 or 「ことがある」. */
function didWords({ what }: DocumentTouch): string {
	if (what === "Page.addScriptToEvaluateOnNewDocument") return NEW_SCRIPT;
	const on = STAYS_ON[what]?.({});
	if (on !== undefined) return on.did;
	if (/cookies?$/iu.test(what)) return "Cookie を書き換えた";
	switch (what.split(".")[0]) {
		case "DOM":
		case "CSS":
			return "DOM やスタイルを書き換えた";
		case "Runtime":
		case "Debugger":
			return "スクリプトを実行した";
		case "CacheStorage":
		case "DOMStorage":
		case "IndexedDB":
		case "ServiceWorker":
		case "Storage":
			return "サイトが保存しているものを書き換えた";
		default:
			return "ページに手を入れた";
	}
}

/** The record of the sites Agents have touched, as the person is told of it. */
export const TOUCHED_SITES = "エージェントが手を入れたサイトの記録";

/** Why the person is asked although the document is clean (`asks`): a clause, for the question and what the Agent is told. */
export function askedFor(touch: DocumentTouch): string {
	if (touch.what === UNREAD)
		return `${TOUCHED_SITES}を DevHub が読めなくなった (${recordedTime(touch.at)}) ため、このサイトに手を入れていないとは確かめられない`;
	return `${touch.beside === true ? "このページとつながっていたページ" : "このサイト"}では、エージェントが${didWords(touch)}ことがある (${touch.what}, ${recordedTime(touch.at)})`;
}

/** What an Agent types, or a script calls, to have DevHub fill something in. */
export type FillVerb = "fill-login" | "fill-login --otp" | "fill-secret";

/**
 * Why a fill is refused in a touched document, and how it becomes clean.
 * `removed`: what DevHub has just taken off the tab, so that a reload is
 * clean; `left`: what it could not, with why.
 */
export function touchedRefusal(
	touch: DocumentTouch,
	verb: FillVerb,
	removed: readonly string[],
	left: readonly string[] = [],
): string {
	const by = `(${touch.what}, ${timeOfDay(touch.at)})`;
	const value = ASKED_VALUES[verb === "fill-secret" ? "secret" : "login"];
	const beside = touch.tab !== undefined;
	const what = didWords(touch);
	const cleared =
		removed.length === 0
			? ""
			: ` DevHub はエージェントが入れたもの (${removed.join("、")}) を${beside ? "つながっているタブ" : "このタブ"}から外しました。`;
	const still =
		left.length === 0
			? ""
			: ` 外せなかったもの: ${left.join("、")}。残っているあいだは、読み込み直しても入力しません。このタブを閉じて、新しいタブで開いてください。`;
	if (beside)
		return `このページとつながっているタブ (タブ ${String(touch.tab)}。このページを開いたか、このページから開かれた) でエージェントが${what}ため ${by}、${value}を入力しません (つながっているページは、入力した値を読めるため)。${cleared}そのタブを読み込み直し、続けてこのタブも読み込み直してから、evaluate も CDP も使わずに、もう一度 ${verb} してください (マスターに確かめます)。読み込み直せないページなら、ログインのページを、リンクやポップアップからではなく \`devhub --tell browser tabs new <url>\` で独立したタブに開き、そのタブで evaluate も CDP も使わずに、もう一度 ${verb} してください。`;
	return `${touch.beside === true ? "このページとつながっていたページで" : "このページでは"}エージェントが${what}ため ${by}、${value}を入力しません (入力した値をそこから読まれないため)。${cleared}${still}\`devhub --tell browser navigate <url>\` で読み込み直してから、evaluate も CDP も使わずに、もう一度 ${verb} してください。`;
}

/** Tabs whose pages may hold one another's window. */
class PageGroup {
	readonly guards = new Set<DocumentGuard>();
	/** The fills into any of them, counted: also those of a tab that is gone. */
	fills = 0;
	/**
	 * What touched a page beside one that has gone too. Nothing of an Agent's
	 * is known to be in the documents there are, and that none was handed on
	 * from the one to the next cannot be told: the person is asked.
	 */
	doubt: DocumentTouch | undefined;
}

/** The tab a guard is on, as it is asked through its mux. */
interface GuardedTab {
	devhub(
		method: EndMethod,
		params: Readonly<Record<string, unknown>>,
		session?: string,
	): Promise<unknown>;
	watchDocuments(): Promise<void>;
}

export class DocumentGuard {
	#group = new PageGroup();
	#through: GuardedTab | undefined;
	#tab: BrowserTabId | undefined;
	/** The main frame's documents, counted. */
	#document = 0;
	/** What touched this document first. */
	#touch: DocumentTouch | undefined;
	/** What touched a document beside this one, gone now. */
	#beside: DocumentTouch | undefined;
	/** What first touched any document of the tab. */
	#wrote: DocumentTouch | undefined;
	/** What Agents left on in the tab, by session and what takes it off. */
	readonly #standing = new Map<string, StandingDocument>();
	/** What Agents sent and no answer has come to: a document that starts meanwhile may be the one it runs in. */
	readonly #underWay = new Set<UnderWay>();
	/** The origins of what each child session (a frame of another site, a worker) has shown. */
	readonly #children = new Map<string, Set<string>>();
	/** This document's fields DevHub filled a secret into; undefined: not locked. */
	#filled: number[] | undefined;
	/** Locked with no field known: a page kept whole and shown again. */
	#unknown = false;
	/** The load the main frame's document came by: its request's id too. */
	#loader: string | undefined;
	readonly #now: () => number;
	readonly #page: GuardedPage;

	/** Without a page, of one with the person's sign-ins, that no site keeps anything for. */
	constructor(
		now: () => number = Date.now,
		page: GuardedPage = {
			url: () => "",
			sites: new SiteTouches(),
			origins: () => [],
			cookieHosts: async () => [],
			certificates: false,
		},
	) {
		this.#now = now;
		this.#page = page;
		this.#group.guards.add(this);
	}

	/** The mux it is on (`DebuggerMux`). */
	on(through: GuardedTab): void {
		this.#through = through;
	}

	/**
	 * Its tab was made: its id, and the guard of the tab whose window it holds
	 * (`window.opener`: a popup Chromium made), whose group it is in.
	 */
	made(tab: BrowserTabId, opener?: DocumentGuard): void {
		this.#tab = tab;
		if (opener === undefined) return;
		this.#group = opener.#group;
		this.#group.guards.add(this);
	}

	/** Its tab is gone. */
	gone(): void {
		this.#handOver();
		this.#group.guards.delete(this);
	}

	#others(): readonly DocumentGuard[] {
		return [...this.#group.guards].filter((one) => one !== this);
	}

	/**
	 * This document goes. What touched it may have reached into those beside it
	 * now, and is theirs; what only came to it so is a doubt from here on.
	 */
	#handOver(): void {
		const touch = this.#touch;
		if (touch !== undefined)
			for (const one of this.#others()) {
				one.#wrote ??= touch;
				one.#beside ??= touch;
			}
		this.#group.doubt ??= this.#beside;
		this.#beside = undefined;
	}

	/** Its Back and Forward were cleared: no document from before this one comes back. */
	historyCleared(): void {
		this.#wrote = this.#touch;
	}

	/**
	 * It shows an empty page, and so does what of its site was beside it: once
	 * every tab of the group does, nothing is left that was reached.
	 */
	emptied(): void {
		for (const one of this.#group.guards)
			if (originOf(one.#page.url()) !== "") return;
		for (const one of this.#group.guards) {
			one.#wrote = undefined;
			one.#beside = undefined;
		}
		this.#group.doubt = undefined;
	}

	/** Every tab's documents of the group are counted from now on. */
	async watched(): Promise<void> {
		for (const one of this.#group.guards) await one.#through?.watchDocuments();
	}

	/** Every event of the page's own session, as the mux hears it. */
	hear(
		method: string,
		params: Readonly<Record<string, unknown>>,
		cdpSession: string | undefined,
	): void {
		if (method === "Target.attachedToTarget") {
			const info = params["targetInfo"] as { url?: unknown } | undefined;
			this.#children.set(
				String(params["sessionId"]),
				new Set([originOf(info?.url)]),
			);
			return;
		}
		if (method === "Target.detachedFromTarget") {
			// What was on in a session goes with it.
			const gone = String(params["sessionId"]);
			this.#children.delete(gone);
			for (const [key, one] of this.#standing)
				if (one.session === gone) this.#standing.delete(key);
			return;
		}
		if (method !== "Page.frameNavigated") return;
		const session = cdpSession ?? "";
		const frame = params["frame"] as NavigatedFrame | undefined;
		if (frame === undefined) return;
		// An empty page is of the site that opened it.
		const origin = originOf(frame.url) || originOf(frame.securityOrigin);
		this.#children.get(session)?.add(origin);
		const acting = [...this.#standing.values(), ...this.#underWay].filter(
			(one) => one.session === session,
		);
		for (const { touch } of acting) this.#page.sites.keep([origin], touch);
		if (session !== "" || !isMainFrame(frame)) return;
		this.#document += 1;
		this.#handOver();
		// What is still on has acted on this one too, and what is under way may.
		this.#touch = this.#lasting() ?? acting[0]?.touch;
		this.#wrote ??= this.#touch;
		// A page kept whole and shown again holds what was written and filled
		// into it.
		const kept = params["type"] === "BackForwardCacheRestore";
		if (kept) {
			this.#touch ??= this.#wrote;
			// It goes on with what was in it, whatever was cleared since.
			if (this.#wrote !== undefined)
				this.#page.sites.keep([origin], this.#wrote);
		}
		// Alone, a new document has nothing beside it that was reached.
		else if (this.#others().length === 0) {
			this.#wrote ??= this.#group.doubt;
			this.#group.doubt = undefined;
		}
		this.#unknown = this.#group.fills > 0 && kept;
		this.#filled = this.#unknown ? [] : undefined;
		this.#loader = frame.loaderId;
	}

	/**
	 * What a client is told of an event, once it was heard here: the event's
	 * parameters, or nothing. The form a filled document sends makes the next
	 * document's request, and is sent again when that one is loaded again: a
	 * document's request is told without its body from the first fill on, in
	 * every tab of the group, since a form may be sent into another's.
	 */
	told(
		method: string,
		params: Record<string, unknown>,
	): Record<string, unknown> | undefined {
		if (
			this.locked() &&
			!TOLD_WHILE_LOCKED.has(method) &&
			!isNewDocument(method, params)
		)
			return undefined;
		if (
			this.#group.fills === 0 ||
			(params["type"] ?? params["resourceType"]) !== "Document" ||
			typeof params["request"] !== "object"
		)
			return params;
		const {
			postData: _data,
			postDataEntries: _entries,
			...request
		} = params["request"] as Record<string, unknown>;
		return { ...params, request };
	}

	/** The document now, by count: a fill checks it has not changed while the person was asked. */
	document(): number {
		return this.#document;
	}

	/**
	 * A command an Agent names, about to go (`browser evaluate`, a script's
	 * `page.evaluate`, every command of a CDP connection): refused while the
	 * page is locked (`LockedPage`); what it does to the document is
	 * remembered. `session`: the tab's child session it is sent to, if one.
	 */
	agentCommand(
		method: string,
		params: Readonly<Record<string, unknown>> = {},
		session = "",
	): void {
		if (this.locked()) throw this.lockedPage();
		if (
			method === "Network.getRequestPostData" &&
			this.#group.fills > 0 &&
			// A document that came before it was watched has a request not known.
			(this.#loader === undefined || params["requestId"] === this.#loader)
		)
			throw new NotAllowed(
				"このページを開いたリクエストの本文は渡しません。DevHub がこのタブか、つながっているタブにシークレットを入力したあとのページなので、送信されたフォームの値が入っていることがあります。応答 (Network.getResponseBody) と、ページが読み込んだあとに送ったリクエストの本文は読めます。",
			);
		// Whether a page is who it says it is stays checked where the
		// person's sign-ins are.
		if (
			method === "Security.setIgnoreCertificateErrors" &&
			!this.#page.certificates
		)
			throw new NotAllowed(CERTIFICATES_KEPT);
		for (const [key, one] of this.#standing)
			if (one.session === session && isEnd(one.ends, method, params))
				this.#standing.delete(key);
		const effect = effectAsSent(method, params);
		if (effect === "leaves") return;
		const touch: DocumentTouch = { what: method, at: this.#now() };
		if (effect === "lasts")
			this.#stands(STAYS_ON[method]?.(params), touch, session);
		this.#keep(session, touch, sitesNamed(params));
		this.#wrote ??= touch;
		this.#touch ??= touch;
	}

	/** The site of what `session` shows was touched, and `named`. */
	#keep(
		session: string,
		touch: DocumentTouch,
		named: readonly string[] = [],
	): void {
		const own = originOf(this.#page.url());
		const site = siteAt(own);
		// The page's session has its frames of the same site too. An empty page
		// is of the site that opened it, one of the group's.
		const page =
			own === ""
				? [
						...this.#page.origins().map(originOf),
						...this.#others().map((one) => originOf(one.#page.url())),
					]
				: [own, ...this.#page.origins().filter((one) => siteAt(one) === site)];
		this.#page.sites.keep(
			[...(this.#children.get(session) ?? page), ...named],
			touch,
		);
	}

	/**
	 * Send what `agentCommand` let through, and answer its answer. A document
	 * that starts before that is touched as well: Chromium holds what is sent
	 * during a navigation for the page that comes.
	 */
	async sending<T>(
		method: string,
		params: Readonly<Record<string, unknown>>,
		session: string | undefined,
		send: () => Promise<T>,
	): Promise<T> {
		if (effectAsSent(method, params) === "leaves") return send();
		const one: UnderWay = {
			session: session ?? "",
			touch: { what: method, at: this.#now() },
		};
		this.#underWay.add(one);
		try {
			// Every site whose cookies go is one the Agent wrote to.
			if (method === "Network.clearBrowserCookies")
				this.#page.sites.keep(await this.#page.cookieHosts(), one.touch);
			const answer = await send();
			this.#answered(method, params, answer, one);
			return answer;
		} finally {
			this.#underWay.delete(one);
			// The page may have changed without being heard.
			this.#keep(one.session, one.touch);
		}
	}

	#stands(
		on: StaysOn | undefined,
		touch: DocumentTouch,
		session: string,
	): void {
		if (on === undefined) return;
		const key = JSON.stringify([session, on.ends]);
		if (!this.#standing.has(key))
			this.#standing.set(key, { ...on, touch, session });
	}

	/**
	 * The fills into the group so far. One made while an Agent's command was
	 * under way makes its answer one of a page that may hold the secret
	 * (`LockedPage`), also when that page went before the answer came.
	 */
	fills(): number {
		return this.#group.fills;
	}

	/** Whether what was read since `fills` may be of a page a secret was filled into. */
	filledSince(fills: number): boolean {
		return this.locked() || this.#group.fills !== fills;
	}

	/** What stays on by its command's answer (a script's identifier) is known now. */
	#answered(
		method: string,
		params: Readonly<Record<string, unknown>>,
		answer: unknown,
		{ session, touch }: UnderWay,
	): void {
		if (!isRecord(answer)) return;
		if (STAYS_ON[method]?.(params) !== undefined) return;
		this.#stands(
			STAYS_ON[method]?.(params, answer as Record<string, unknown>),
			touch,
			session,
		);
	}

	/** The touch of what is on still. */
	#lasting(): DocumentTouch | undefined {
		return this.#standing.values().next().value?.touch;
	}

	/**
	 * What touched this document or one of its group's, if anything: first what
	 * a reload does not clean, then this one's own; else what the person is to
	 * be asked for (`asks`): its site was touched, or a page beside one of the
	 * group's that has gone (`PageGroup.doubt`).
	 */
	touched(): DocumentTouch | undefined {
		const own = this.#touches();
		if (own !== undefined) return own;
		for (const one of this.#others()) {
			const touch = one.#touches();
			if (touch !== undefined)
				return {
					...touch,
					...(one.#tab === undefined ? {} : { tab: one.#tab }),
				};
		}
		const origin = originOf(this.#page.url());
		const site = this.#page.sites.of(origin);
		if (site !== undefined)
			return {
				what: site.what,
				at: site.at,
				asks: true,
				clears: siteAt(origin),
			};
		const above = this.#page.sites.above(origin);
		if (above !== undefined)
			return {
				what: above.what,
				at: above.at,
				asks: true,
				clears: EVERY_SITE,
			};
		const { doubt } = this.#group;
		if (doubt !== undefined) return { ...doubt, beside: true, asks: true };
		const unread = this.#page.sites.unread();
		return unread && { ...unread, asks: true, clears: EVERY_SITE };
	}

	/** What touched this very document, or may have from one beside it. */
	#touches(): DocumentTouch | undefined {
		return (
			this.#lasting() ??
			this.#touch ??
			(this.#beside === undefined
				? undefined
				: { ...this.#beside, beside: true })
		);
	}

	/**
	 * Take off what Agents left on in the group's tabs, each through its own
	 * tab: the next documents are clean of it. Those there now stay touched:
	 * what it did there is done. Answers what was taken off, and what was not,
	 * with why.
	 */
	async takeOff(): Promise<{
		readonly removed: readonly string[];
		readonly left: readonly string[];
	}> {
		const removed: string[] = [];
		const left: string[] = [];
		for (const guard of this.#group.guards)
			for (const [key, one] of [...guard.#standing]) {
				try {
					await guard.#through?.devhub(
						one.ends.method,
						one.ends.params,
						one.session === "" ? undefined : one.session,
					);
				} catch (error) {
					if (!isGone(one.ends.method, error)) {
						left.push(`${one.thing} (${failureText(error)})`);
						continue;
					}
				}
				guard.#touch ??= one.touch;
				guard.#standing.delete(key);
				removed.push(one.thing);
			}
		return { removed, left };
	}

	/** A secret was filled into `fields` of this document: locked until it goes. */
	lock(fields: readonly number[]): void {
		this.#group.fills += 1;
		this.#filled = [...(this.#filled ?? []), ...fields];
	}

	/** Whether this document or one of its group's holds a secret DevHub filled in. */
	locked(): boolean {
		return this.#lockedBy() !== undefined;
	}

	/** The guard of the filled document: this one's first. */
	#lockedBy(): DocumentGuard | undefined {
		return [this, ...this.#others()].find((one) => one.#filled !== undefined);
	}

	/** What a refusal of a locked page adds where the secret is in another tab: which, and until when. */
	where(): string {
		const by = this.#lockedBy();
		return by === undefined || by === this
			? ""
			: ` 入力したのは、このタブとつながっているタブ ${String(by.#tab)} のページです (つながっているページは値を読めるため、このタブでも同じです)。そのタブが別のページに移るか閉じると、また使えます。`;
	}

	/** The refusal of a command an Agent names. */
	lockedPage(): LockedPage {
		return new LockedPage(this.where());
	}

	/** The fields of this document DevHub filled a secret into; nothing where some are not known. */
	filled(): readonly number[] | undefined {
		return this.#unknown ? undefined : (this.#filled ?? []);
	}
}
