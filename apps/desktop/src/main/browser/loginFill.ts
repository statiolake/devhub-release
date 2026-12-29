/**
 * DevHub's fill of a login, or of a secret, into an Agent's page
 * (`docs/secrets.md`, "Logins in the browser"): `browser logins`,
 * `browser fill-login`, `browser fill-secret` and a script's
 * `page.fillLogin`, one implementation for every road.
 *
 * The Agent asks; DevHub finds the candidates (`Credentials.logins`), checks
 * the document is clean (`documentGuard.ts`), finds the fields, asks the
 * person (`Credentials.approve`), checks again that nothing changed while
 * they were asked, and fills the fields itself under its own identity
 * (`DebuggerMux.devhub`, which no Agent client hears): the value goes from
 * the store to the page in one `Input.insertText`, and the Agent learns only
 * that it was filled and how long the value was. Then the document is
 * locked until it goes.
 *
 * The fields are found as a password manager finds them — the page's first
 * visible `input[type=password]`, and the `autocomplete="username"`/`email`
 * field (else the last text field) before it — or named by ref when the
 * page is unusual. A password goes only into an `input[type=password]`,
 * whoever named the field, so it cannot be written into a field the page
 * shows or sends elsewhere. Only the top frame's document is filled: a
 * field in a frame is refused, said.
 */

import type { EvaluateResult } from "./pageThrown.js";
import type { DriverAnswer } from "./verbs.js";
import { timeLength } from "../../model/amounts.js";
import { LOGIN_CODE_MS } from "../../model/browserVerbCards.js";
import { webAddress } from "../../model/outsideLinks.js";
import { type AgentRoad, type SecretOutcome } from "./audit.js";
import { grantToggleName } from "../../model/commands.js";
import { failureText } from "../../model/failure.js";
import {
	fillLoginsRefusal,
	type AgentGrant,
	EACH_FILL,
} from "../../model/grants.js";
import { maskOf } from "../../model/redactions.js";
import {
	type ApprovedLogin,
	CredentialRefused,
	type Credentials,
	type FillRequest,
	type LoginCandidate,
	viaWords,
	type AskingAgent,
	approvedBy,
} from "../secrets/credentials.js";
import { handedOut } from "../secrets/handedOut.js";
import { checkStillGranted, handOut, WHILE } from "../secrets/handOut.js";
import { NotTheAgentsTurn } from "./control.js";
import {
	documentNow,
	documentWent,
	type PageDocument,
} from "./pageDocument.js";
import {
	askedFor,
	touchedRefusal,
	type DocumentTouch,
	type FillVerb,
} from "./documentGuard.js";
import { REFUSED_ON_FILLED } from "./policy.js";
import { keepClipboard } from "./clipboardKept.js";
import { devhubWorld, handOf } from "./devhubWorlds.js";
import { framesOf, objectOf, letGo } from "./pagePoint.js";
import { type AxNode, axText } from "./snapshot.js";
import { refOf } from "../../model/pageRef.js";
import type { BrowserTab } from "./types.js";

const OTP_FILL = "fill-login --otp";

const NOW_LOCKED = `このページが変わるまで ${REFUSED_ON_FILLED}は使えない`;

/** A page that shows what DevHub filled in: why it is not pictured, a clause. */
export const SECRET_IN_SIGHT =
	"DevHub が入力したシークレットの値がページに見えているため";

/** Why a value in sight keeps a page from being pictured. */
export const NOT_HIDDEN_IN_PICTURES = "画像の中の値は伏せられないため";

/** Who asks for a fill, and how they may. */
export interface FillContext extends AskingAgent {
	readonly tab: BrowserTab;
	/** `cli` (a verb) or `script` (`page.fillLogin`): the log's road. */
	readonly road: Exclude<AgentRoad, "cdp">;
	readonly credentials: Credentials;
	/** The Agent's grants now: read again after the person was asked. */
	readonly grants: () => readonly AgentGrant[];
	/** Clear what a site (or `EVERY_SITE`) keeps in the tab's profile, when the person chooses it. */
	readonly clearSite: (site: string) => Promise<void>;
	readonly gone?: AbortSignal;
}

/** `fill-login`'s choices. */
export interface LoginFillRequest {
	readonly user?: string;
	/** The fields, by backend node id, when the Agent names them. */
	readonly usernameNode?: number;
	readonly passwordNode?: number;
	/** Fill the one-time code of the login approved last on this tab. */
	readonly otp: boolean;
}

type LoginFieldRole = "user" | "password" | "otp" | "secret";

/** The page's origin, or a refusal for a page that is not a site. */
function originOf(tab: BrowserTab): string {
	const url = webAddress(tab.contents.getURL());
	if (url === undefined)
		throw new NotTheAgentsTurn(
			`このタブのページ (${tab.contents.getURL()}) はサイトのページではないため、ログイン情報を入力しません。ログインするサイトを開いてから (devhub --tell browser navigate https://…) もう一度頼んでください。`,
		);
	return url.origin;
}

/** A `CredentialRefused` as the refusal the Agent is told (the log counts it refused). */
async function refusing<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (failure: unknown) {
		if (failure instanceof CredentialRefused)
			throw new NotTheAgentsTurn(failure.message);
		throw failure;
	}
}

/** What an Agent that may not ask for a fill is told; none: it may. */
function noGrant(context: FillContext): string | undefined {
	return context.grants().includes("fill_logins")
		? undefined
		: fillLoginsRefusal(context.agentName, grantToggleName);
}

/** Without the grant nothing of the page or of its logins is looked at. */
function checkGrant(context: FillContext): Credentials {
	const none = noGrant(context);
	if (none !== undefined) throw new NotTheAgentsTurn(none);
	return context.credentials;
}

// ------------------------------------------------------------------ logins

/** `browser logins`: the page's candidates, never a value. */
export async function listLogins(context: FillContext): Promise<DriverAnswer> {
	const credentials = checkGrant(context);
	const origin = originOf(context.tab);
	const list = await credentials.logins(context.tab.contents.getURL());
	if (list.candidates.length === 0)
		return {
			message: credentials.noLogin(origin, list),
			data: { origin, logins: [], unread: list.unread },
		};
	const lines = list.candidates.map(
		(one) =>
			`- ${one.user} — ${one.source}${one.title === "" ? "" : ` ${one.title}`}${one.exact ? "" : ` (${one.origin} の項目)`}${one.hints.length === 0 ? "" : `: ${one.hints.join(" / ")}`}`,
	);
	return {
		message: `${origin} のログイン情報 (値は出さない。使うものを fill-login --user <ID> で選ぶ。${EACH_FILL}):\n${lines.join("\n")}${list.unread.length === 0 ? "" : `\n${list.unread.join("\n")}`}`,
		data: {
			origin,
			logins: list.candidates.map((one) => ({
				user: one.user,
				source: one.source,
				title: one.title,
				hints: one.hints,
				origin: one.origin,
				exact: one.exact,
			})),
			unread: list.unread,
		},
	};
}

// ------------------------------------------------------------------ fields

/** DevHub's world in the tab's top document, made afresh for each fill. */
async function world(tab: BrowserTab): Promise<number> {
	const send = handOf(tab.mux);
	const [frameId] = await framesOf(send);
	return devhubWorld(send, frameId, "fill");
}

/** Finds a login form's field, as a password manager does: the element, or null. */
const FIND_LOGIN_FIELD_SOURCE = `function(role) {
  const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const inputs = [...document.querySelectorAll("input")].filter((el) => !el.disabled && !el.readOnly && shown(el));
  const password = inputs.find((el) => el.type === "password" && el.autocomplete !== "new-password") ?? inputs.find((el) => el.type === "password") ?? null;
  if (role === "password") return password;
  if (role === "otp") return inputs.find((el) => el.autocomplete === "one-time-code" || globalThis.codeFields?.has(el)) ?? null;
  const before = password === null ? inputs : inputs.slice(0, inputs.indexOf(password));
  const named = before.filter((el) => /(^|\\s)(username|email)(\\s|$)/.test(el.autocomplete));
  if (named.length > 0) return named[named.length - 1];
  const texts = before.filter((el) => ["text", "email", "tel"].includes(el.type));
  return texts.length > 0 ? texts[texts.length - 1] : null;
}`;

/**
 * Checks a field for its role, and focuses and selects it: `{ ok }` or
 * `{ problem }`. One about to hold a secret is set not to be kept: Chromium
 * keeps what is in a field with the tab's history, and puts it back when the
 * page is loaded again or come back to, into a document that is not locked.
 */
const PREPARE_SOURCE = `function(role, focus) {
  const el = this;
  const field = el instanceof HTMLInputElement || (role === "secret" && el instanceof HTMLTextAreaElement);
  if (!field) return { problem: "not-input", tag: el.nodeName ? el.nodeName.toLowerCase() : "?" };
  if (el.ownerDocument !== document) return { problem: "frame" };
  if (role === "password" && el.type !== "password") return { problem: "not-password", type: el.type };
  if (el.disabled || el.readOnly) return { problem: "disabled" };
  if (focus && role !== "user") {
    if (role === "otp") (globalThis.codeFields ??= new WeakSet()).add(el);
    el.autocomplete = "off";
  }
  if (focus) { el.focus(); if (typeof el.select === "function") el.select(); }
  return { ok: true, type: el.type };
}`;

/** The backend node of the field `role` finds on the page; undefined: none. */
async function findField(
	tab: BrowserTab,
	context: number,
	role: Exclude<LoginFieldRole, "secret">,
): Promise<number | undefined> {
	const answer = (await tab.mux.devhub("Runtime.callFunctionOn", {
		executionContextId: context,
		functionDeclaration: FIND_LOGIN_FIELD_SOURCE,
		arguments: [{ value: role }],
		returnByValue: false,
	})) as { result: { objectId?: string; subtype?: string } };
	const objectId = answer.result.objectId;
	if (objectId === undefined || answer.result.subtype === "null")
		return undefined;
	try {
		const { node } = (await tab.mux.devhub("DOM.describeNode", {
			objectId,
		})) as { node: { backendNodeId: number } };
		return node.backendNodeId;
	} finally {
		letGo(handOf(tab.mux), objectId);
	}
}

/** What the page's own script says of a field that cannot take a role. */
interface FieldProblem {
	problem?: string;
	type?: string;
	tag?: string;
}

/** Why a field cannot take `role`, in the Agent's words; none: it can. */
function fieldProblem(
	problem: FieldProblem,
	node: number,
	role: LoginFieldRole,
): string | undefined {
	const ref = refOf(node);
	switch (problem.problem) {
		case undefined:
			return undefined;
		case "frame":
			return `${ref} はフレームの中の欄なので、入力しません (ログイン情報はページの一番上の文書の欄にだけ入れる。別のオリジンのフレームは、そのサイトのふりをしたページかもしれないため)。ログインフォームのページそのものを開いてから頼んでください。`;
		case "not-password":
			return `${ref} は input[type=password] ではない (type=${problem.type ?? "?"}) ため、パスワードを入れません。パスワードは、ページが伏せて表示する欄にだけ入れます。snapshot でパスワードの欄の ref を確かめ、--password-ref に渡してください。`;
		case "not-input":
			return `${ref} は入力欄ではない (${problem.tag ?? "?"}) ため、入力しません。snapshot で${role === "user" ? "ユーザー ID" : role === "otp" ? "コード" : role === "secret" ? "入れる" : "パスワード"}の欄の ref を確かめてください。`;
		case "disabled":
			return `${ref} は無効か読み取り専用の欄なので、入力しません。`;
		default:
			return `${ref} には入力できません (${problem.problem})。`;
	}
}

/** What `onField` answers of a node the page's own document does not have. */
const GONE = Symbol("not in the page's document");
type Gone = typeof GONE;

/** What `source` answers, called on a node in DevHub's world of the page's own document. */
async function onField(
	tab: BrowserTab,
	context: number,
	node: number,
	source: string,
	values: readonly unknown[] = [],
): Promise<unknown> {
	const send = handOf(tab.mux);
	const objectId = await objectOf(send, {
		backendNodeId: node,
		executionContextId: context,
	}).catch(() => undefined);
	if (objectId === undefined) return GONE;
	try {
		const { result } = (await send("Runtime.callFunctionOn", {
			objectId,
			functionDeclaration: source,
			arguments: values.map((value) => ({ value })),
			returnByValue: true,
		})) as Pick<EvaluateResult, "result">;
		return result.value;
	} finally {
		letGo(send, objectId);
	}
}

/**
 * Checks `node` for `role` in DevHub's world, focusing and selecting it when
 * `focus`; throws the Agent's refusal for a field that may not take it.
 */
async function prepare(
	tab: BrowserTab,
	context: number,
	node: number,
	role: LoginFieldRole,
	focus: boolean,
): Promise<void> {
	const problem = (await onField(tab, context, node, PREPARE_SOURCE, [
		role,
		focus,
	])) as FieldProblem | undefined | Gone;
	if (problem === GONE)
		throw new NotTheAgentsTurn(
			`${refOf(node)} はこのページにない (消えたか、フレームの中にある)。snapshot を取り直して ref を確かめてください。`,
		);
	const refused = fieldProblem(problem ?? {}, node, role);
	if (refused !== undefined) throw new NotTheAgentsTurn(refused);
}

/**
 * Throws unless the tab still shows `of` and the Agent still has the grant:
 * asked with nothing awaited before the value goes.
 */
function checkStands(
	context: FillContext,
	of: PageDocument,
	when: string,
): void {
	const went = documentWent(context.tab, of);
	if (went !== undefined)
		throw new NotTheAgentsTurn(
			`${when}${went}ため、入力していません。いまのページでもう一度実行してください。`,
		);
	checkStillGranted(() => noGrant(context), when);
}

/** Focus and select `node` of `of`, and insert `text` there: DevHub's own typing. */
async function insert(
	fill: FillContext,
	of: PageDocument,
	context: number,
	node: number,
	role: LoginFieldRole,
	text: string,
): Promise<void> {
	const { tab } = fill;
	await prepare(tab, context, node, role, true);
	// An Agent's press just before may let the page still copy.
	await keepClipboard(tab.mux);
	checkStands(fill, of, WHILE.read);
	await tab.mux.devhub("Input.insertText", { text });
}

/**
 * What touched the tab's document now, by what comes of it: a fill is
 * refused, or the person is only asked first (`DocumentTouch.asks`).
 */
function touchOf(tab: BrowserTab): {
	readonly refuses?: DocumentTouch;
	readonly asks?: DocumentTouch;
} {
	const touch = tab.mux.guard.touched();
	if (touch === undefined) return {};
	return touch.asks === true ? { asks: touch } : { refuses: touch };
}

/**
 * Refused when an Agent has touched the document or one of its group's: what
 * it did, and what outlives a document taken off the tabs first, so that a reload is clean.
 * What only makes the person asked (`DocumentTouch.asks`) is not refused here.
 */
async function checkClean(tab: BrowserTab, verb: FillVerb): Promise<void> {
	const { guard } = tab.mux;
	await guard.watched();
	const { refuses } = touchOf(tab);
	if (refuses === undefined) return;
	const { removed, left } = await guard.takeOff();
	throw new NotTheAgentsTurn(touchedRefusal(refuses, verb, removed, left));
}

/** The log's line of an approval: by what, and what the person was told with the question. */
function approvedNote(
	via: Parameters<typeof viaWords>[0],
	asking: DocumentTouch | undefined,
): string {
	return `${approvedBy(via)}${asking === undefined ? "" : `。${askedFor(asking)}と知らせた`}`;
}

/** What the Agent is told of a fill the person was asked about for `asking`. */
function askedWords(asking: DocumentTouch | undefined): string {
	return asking === undefined
		? ""
		: `${askedFor(asking)}ため、マスターに確かめました。マスターは、自分で入力せず DevHub に入力させることを選びました。`;
}

/**
 * After the person was asked: the page is still the one they approved for,
 * and `asking` is what they were told of it.
 */
function checkUnchanged(
	context: FillContext,
	of: PageDocument,
	verb: FillVerb,
	asking: DocumentTouch | undefined,
): void {
	checkStands(context, of, WHILE.asked);
	const { refuses, asks } = touchOf(context.tab);
	if (refuses !== undefined)
		throw new NotTheAgentsTurn(touchedRefusal(refuses, verb, []));
	if (asks !== undefined && asking === undefined)
		throw new NotTheAgentsTurn(
			`${WHILE.asked}事情が変わったため、入力していません: ${askedFor(asks)}。マスターが承認したときには、そのことを知らせていません。もう一度 ${verb} してください。マスターに、そのことを知らせて確かめ直します。`,
		);
}

// -------------------------------------------------------------------- fill

/**
 * One value into `node`, once the person approved it for this page: read
 * only while the page is still the one they approved for, and with no
 * Agent's command able to reach it any more.
 */
function filling<Given>(
	context: FillContext,
	verb: FillVerb,
	node: number,
	asked: Pick<FillRequest, "origin" | "kind" | "user" | "candidates" | "field">,
	give: (
		approved: ApprovedLogin,
		asking: DocumentTouch | undefined,
		of: PageDocument,
	) => Promise<Given>,
): Promise<Given> {
	const { tab } = context;
	const { asks: asking } = touchOf(tab);
	const clears = asking?.clears;
	const of = documentNow(tab);
	return handOut({
		noGrant: () => noGrant(context),
		approve: () =>
			context.credentials.approve({
				agentId: context.agentId,
				agentName: context.agentName,
				workspaceId: context.workspaceId,
				tab: tab.id,
				...asked,
				...(asking === undefined ? {} : { warning: askedFor(asking) }),
				...(clears === undefined
					? {}
					: {
							clearing: { site: clears, run: () => context.clearSite(clears) },
						}),
				...(context.gone === undefined ? {} : { gone: context.gone }),
			}),
		give: (approved) => {
			checkUnchanged(context, of, verb, asking);
			// Locked now, while it is clean: no Agent command reaches the page
			// between this check and the value in it. A failed insert leaves it
			// locked, the strict side.
			tab.mux.guard.lock([node]);
			return give(approved, asking, of);
		},
		// Said to the Agent and logged with every other refusal of the verb.
		refused: () => undefined,
	});
}

/** A fill's line in the credentials' log: what was filled, once it is known. */
type FillLog = (
	outcome: Exclude<SecretOutcome, "failed">,
	target: string | undefined,
	detail: string,
	textLength?: number,
) => void;

/** One fill asked for by an Agent, each refusal of it told to the Agent and logged. */
async function loggedFill(
	context: FillContext,
	action: FillVerb,
	fill: (
		credentials: Credentials,
		origin: string,
		log: FillLog,
	) => Promise<DriverAnswer>,
	/** What it was to fill, where that is known before. */
	asked?: string,
): Promise<DriverAnswer> {
	const credentials = checkGrant(context);
	const origin = originOf(context.tab);
	const log: FillLog = (outcome, target, detail, textLength) => {
		credentials.record({
			by: { kind: "agent", agentId: context.agentId },
			road: context.road,
			tab: context.tab.id,
			url: origin,
			action,
			...(target === undefined ? {} : { target }),
			...(textLength === undefined ? {} : { textLength }),
			outcome,
			detail,
		});
	};
	try {
		return await refusing(() => fill(credentials, origin, log));
	} catch (failure: unknown) {
		if (failure instanceof NotTheAgentsTurn)
			log("refused", asked, failure.message);
		throw failure;
	}
}

/** A login filled in, as the log names it. */
const loginTarget = (one: LoginCandidate): string =>
	`${one.source} ${one.item} (${one.user})`;

/** `browser fill-login` / `page.fillLogin`. */
export function fillLogin(
	context: FillContext,
	request: LoginFillRequest,
): Promise<DriverAnswer> {
	return request.otp
		? loggedFill(context, OTP_FILL, (credentials, origin, log) =>
				fillCode(context, credentials, origin, log),
			)
		: loggedFill(context, "fill-login", (credentials, origin, log) =>
				fillPassword(context, credentials, origin, request, log),
			);
}

async function fillPassword(
	context: FillContext,
	credentials: Credentials,
	origin: string,
	request: LoginFillRequest,
	log: FillLog,
): Promise<DriverAnswer> {
	const { tab } = context;
	const list = await credentials.logins(tab.contents.getURL());
	if (list.candidates.length === 0)
		throw new NotTheAgentsTurn(credentials.noLogin(origin, list));
	await checkClean(tab, "fill-login");
	const scope = await world(tab);
	const passwordNode =
		request.passwordNode ?? (await findField(tab, scope, "password"));
	if (passwordNode === undefined)
		throw new NotTheAgentsTurn(
			`このページ (${origin}) にパスワードの欄 (表示されている input[type=password]) が見つからないため、入力しませんでした。ID とパスワードの画面が分かれているサイトなら、パスワードの画面に進んでから頼んでください。欄があるのに見つからないなら、snapshot で ref を確かめて --password-ref eN (と --username-ref eM) を付けてください。`,
		);
	const userNode =
		request.usernameNode ?? (await findField(tab, scope, "user"));
	await prepare(tab, scope, passwordNode, "password", false);
	if (userNode !== undefined)
		await prepare(tab, scope, userNode, "user", false);
	return filling(
		context,
		"fill-login",
		passwordNode,
		{
			origin,
			kind: "login",
			...(request.user === undefined ? {} : { user: request.user }),
			candidates: list.candidates,
		},
		async (approved, asking, of) => {
			const { chosen } = approved;
			const value = await credentials.value(
				chosen,
				`${context.agentName} の ${origin} へのログイン (${chosen.user})`,
			);
			const fresh = await world(tab);
			if (userNode !== undefined)
				await insert(context, of, fresh, userNode, "user", chosen.user);
			await insert(
				context,
				of,
				fresh,
				passwordNode,
				"password",
				value.reveal("fill"),
			);
			let code = "";
			if (chosen.otp !== undefined) {
				const otpNode = await findField(tab, fresh, "otp");
				if (otpNode !== undefined) {
					tab.mux.guard.lock([otpNode]);
					// The password is in already: a code that cannot be read (an item
					// without one), or whose page went, is said beside it, not a
					// failure of the fill.
					try {
						const length = await fillOtp(
							chosen,
							otpFor(context.agentName, origin, chosen.user),
							(text) => insert(context, of, fresh, otpNode, "otp", text),
						);
						code = `、ワンタイムパスワード ${maskOf(length)}`;
					} catch (failure: unknown) {
						if (
							!(failure instanceof CredentialRefused) &&
							!(failure instanceof NotTheAgentsTurn)
						)
							throw failure;
						code = `。ワンタイムパスワードの欄には入れていません: ${failure.message}`;
					}
				}
				credentials.openOtp({
					agentId: context.agentId,
					tab: tab.id,
					origin,
					chosen,
					warned: asking !== undefined,
				});
			}
			log(
				"ok",
				loginTarget(chosen),
				approvedNote(approved.via, asking),
				value.length,
			);
			return {
				message: `ログイン情報を入力しました: user ${chosen.user}、パスワード ${maskOf(value.length)}${code}。${userNode === undefined ? "ユーザー ID の欄は見つからなかったので、ID は入れていません (要るなら type で入れる)。" : ""}送信はしていない: ログインボタンを click するか press-key Enter で送る。${NOW_LOCKED}。${askedWords(asking)}`,
				data: {
					user: chosen.user,
					filled: true,
					passwordLength: value.length,
					source: chosen.source,
					approved: approved.via,
					...(userNode === undefined ? {} : { usernameRef: refOf(userNode) }),
					passwordRef: refOf(passwordNode),
				},
			};
		},
	);
}

async function fillCode(
	context: FillContext,
	credentials: Credentials,
	origin: string,
	log: FillLog,
): Promise<DriverAnswer> {
	const { tab } = context;
	const { chosen, warned } = credentials.otpFor({
		agentId: context.agentId,
		tab: tab.id,
		origin,
	});
	await checkClean(tab, OTP_FILL);
	const scope = await world(tab);
	const node = await findField(tab, scope, "otp");
	if (node === undefined)
		throw new NotTheAgentsTurn(
			`このページ (${origin}) にワンタイムパスワードの欄 (autocomplete="one-time-code") が見つからないため、コードを入力しませんでした。コードを求める画面に進んでから、${timeLength(LOGIN_CODE_MS)}以内に頼んでください。`,
		);
	// Clean still, and locked at once: nothing of the Agent's runs in
	// between (`fillPassword`).
	await checkClean(tab, OTP_FILL);
	const give = async (
		how: string,
		of: PageDocument,
		asking?: DocumentTouch,
	) => {
		const length = await fillOtp(
			chosen,
			otpFor(context.agentName, origin, chosen.user),
			async (text) => insert(context, of, await world(tab), node, "otp", text),
		);
		log("ok", loginTarget(chosen), how, length);
		return {
			message: `ワンタイムパスワードを入力しました: user ${chosen.user}、コード ${maskOf(length)}。送信はしていない。${askedWords(asking)}`,
			data: { user: chosen.user, filled: true, codeLength: length },
		};
	};
	// Approved with its login: asked for by itself only for what the person
	// was not told of then.
	if (!warned && touchOf(tab).asks !== undefined)
		return filling(
			context,
			OTP_FILL,
			node,
			{ origin, kind: "code", candidates: [chosen] },
			({ via }, asking, of) => give(approvedBy(via), of, asking),
		);
	const of = documentNow(tab);
	checkStands(context, of, "欄を調べるあいだに");
	tab.mux.guard.lock([node]);
	return give("ログインの承認に含まれる", of);
}

/**
 * The current code of an approved login, read from its source and put into
 * the page by `put`. Its length.
 */
async function fillOtp(
	chosen: LoginCandidate,
	why: string,
	put: (text: string) => Promise<void>,
): Promise<number> {
	if (chosen.otp === undefined)
		throw new CredentialRefused(
			`${chosen.item} にはワンタイムパスワードがないため、コードを入力しませんでした。`,
		);
	let code;
	try {
		code = await chosen.otp(why);
	} catch (failure: unknown) {
		throw new CredentialRefused(
			`${chosen.source} からワンタイムパスワードを読めなかったため、コードを入力しませんでした (${failureText(failure)})。`,
		);
	}
	await put(code.reveal("fill"));
	return code.length;
}

/** `browser fill-secret --ref eN <reference>`: a value of `[secrets] for_agents` into one field. */
export function fillSecret(
	context: FillContext,
	node: number,
	element: string | undefined,
	reference: string,
): Promise<DriverAnswer> {
	const { tab } = context;
	const field = element ?? refOf(node);
	const target = `${reference} → ${field}`;
	return loggedFill(
		context,
		"fill-secret",
		async (credentials, origin, log) => {
			const candidate = credentials.secretCandidate(reference, origin);
			await checkClean(tab, "fill-secret");
			const scope = await world(tab);
			await prepare(tab, scope, node, "secret", false);
			return filling(
				context,
				"fill-secret",
				node,
				{ origin, kind: "secret", candidates: [candidate], field },
				async ({ chosen, via }, asking, of) => {
					const value = await credentials.value(
						chosen,
						`${context.agentName} の ${origin} の欄 ${field}`,
					);
					await insert(
						context,
						of,
						await world(tab),
						node,
						"secret",
						value.reveal("fill"),
					);
					log("ok", target, approvedNote(via, asking), value.length);
					return {
						message: `${chosen.item} を ${field} に入力しました: ${maskOf(value.length)}。送信はしていない。${NOW_LOCKED}${(await shownAsText(tab, node)) ? "。この欄は値を伏せずに表示するので、このページが変わるまでスクリーンショットも撮れない" : ""}。${askedWords(asking)}`,
						data: {
							ref: reference,
							field: refOf(node),
							filled: true,
							length: value.length,
							approved: via,
						},
					};
				},
			);
		},
		target,
	);
}

// -------------------------------------------------------------- screenshot

/** Whether a field DevHub filled shows its value as text now (a "show password" toggle). */
async function shownAsText(tab: BrowserTab, node: number): Promise<boolean> {
	try {
		return (
			(await onField(
				tab,
				await world(tab),
				node,
				"function(){ return this.isConnected && this.type !== 'password'; }",
			)) === true
		);
	} catch {
		// The field went with its document: nothing of it is drawn.
		return false;
	}
}

/**
 * Whether the page draws a value DevHub handed out, anywhere: in another
 * field, or in the text of it or of an iframe. Asked only of a page a secret
 * was filled into.
 */
async function secretDrawn(tab: BrowserTab): Promise<boolean> {
	if (!tab.mux.guard.locked()) return false;
	for (const frameId of await framesOf(handOf(tab.mux))) {
		const { nodes } = (await tab.mux.devhub("Accessibility.getFullAXTree", {
			frameId,
		})) as { nodes: readonly AxNode[] };
		for (const { name, value } of nodes)
			for (const drawn of [axText(name), axText(value)])
				if (drawn !== undefined && handedOut.masked(drawn) !== drawn)
					return true;
	}
	return false;
}

/**
 * Why no picture of the tab may be taken now, whoever it is for (an image
 * cannot be masked): a field DevHub filled a secret into is not
 * `type=password`, or the page draws the value elsewhere. None: it may.
 */
export async function screenshotRefusal(
	tab: BrowserTab,
): Promise<string | undefined> {
	const filled = tab.mux.guard.filled();
	if (filled === undefined)
		return "DevHub がシークレットを入力したページが、履歴から元のまま表示されています。どの欄に値があるかを確かめられないため、スクリーンショットは撮りません。ページを読み込み直すか、別のページに移ってから撮ってください。";
	for (const node of filled)
		if (await shownAsText(tab, node))
			return `このページでシークレットを入力した欄 (${refOf(node)}) が、いま値を伏せずに表示しているため、スクリーンショットは撮りません (${NOT_HIDDEN_IN_PICTURES})。欄を伏せた表示に戻すか (「パスワードを表示」を切る)、別のページに移ってから撮ってください。`;
	if (await secretDrawn(tab))
		return `${SECRET_IN_SIGHT}、スクリーンショットは撮りません (${NOT_HIDDEN_IN_PICTURES})。値が見えない状態に戻すか、別のページに移ってから撮ってください。`;
	return undefined;
}

/** What a one-time code is asked of the keeper for, as the person is told. */
const otpFor = (agent: string, origin: string, user: string): string =>
	`${agent} の ${origin} へのログイン (${user}) のワンタイムパスワード`;
