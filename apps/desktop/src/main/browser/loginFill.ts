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

import {
	fillLoginsRefusal,
	type AgentGrant,
} from "../../model/browserAccess.js";
import { maskOf } from "../../model/redactions.js";
import {
	CredentialRefused,
	type Credentials,
	type LoginCandidate,
} from "../secrets/credentials.js";
import { NotTheAgentsTurn } from "./control.js";
import { touchedRefusal } from "./documentGuard.js";
import type { BrowserTab } from "./types.js";

/** The isolated world the fields are found and focused in. */
const FILL_WORLD = "devhub-fill";

/** Who asks for a fill, and how they may. */
export interface FillContext {
	readonly tab: BrowserTab;
	readonly workspaceId: string;
	readonly agentId: string;
	readonly agentName: string;
	/** `cli` (a verb) or `script` (`page.fillLogin`): the log's road. */
	readonly road: "cli" | "script";
	readonly credentials: Credentials | undefined;
	/** The Agent's grants now: read again after the person was asked. */
	readonly grants: () => readonly AgentGrant[];
	/** How the person checks a grant, as the command line labels it. */
	readonly toggle: (grant: AgentGrant) => string;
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

/** What the Agent learns of a fill. */
export interface FillOutcome {
	readonly message: string;
	readonly data: Record<string, unknown>;
}

type Role = "user" | "password" | "otp" | "secret";

/** The page's origin, or a refusal for a page that is not a site. */
function originOf(tab: BrowserTab): string {
	let url: URL;
	try {
		url = new URL(tab.contents.getURL());
	} catch {
		url = new URL("about:blank");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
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

/** Throws the grant's refusal when the Agent may not ask for a fill. */
function checkGrant(context: FillContext): Credentials {
	if (!context.grants().includes("fill_logins"))
		throw new NotTheAgentsTurn(
			fillLoginsRefusal(context.agentName, context.toggle),
		);
	if (context.credentials === undefined)
		throw new Error(
			"この DevHub にはログイン情報の出どころがありません (DevHub の保存先が開けていません)。マスターに伝えてください。",
		);
	return context.credentials;
}

// ------------------------------------------------------------------ logins

/** `browser logins`: the page's candidates, never a value. */
export async function listLogins(context: FillContext): Promise<FillOutcome> {
	const credentials = checkGrant(context);
	const origin = originOf(context.tab);
	const list = await credentials.logins(context.tab.contents.getURL());
	if (list.candidates.length === 0)
		return {
			message: `### Result\n${credentials.noLogin(origin, list)}`,
			data: { origin, logins: [], unread: list.unread },
		};
	const lines = list.candidates.map(
		(one) =>
			`- ${one.user} — ${one.source}${one.title === "" ? "" : ` ${one.title}`}${one.exact ? "" : ` (${one.origin} の項目)`}${one.hints.length === 0 ? "" : `: ${one.hints.join(" / ")}`}`,
	);
	return {
		message: `### Result\n${origin} のログイン情報 (値は出さない。使うものを fill-login --user <ID> で選ぶ。入力のたびにマスターが承認する):\n${lines.join("\n")}${list.unread.length === 0 ? "" : `\n${list.unread.join("\n")}`}`,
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
	const { frameTree } = (await tab.mux.devhub("Page.getFrameTree")) as {
		frameTree: { frame: { id: string } };
	};
	const { executionContextId } = (await tab.mux.devhub(
		"Page.createIsolatedWorld",
		{ frameId: frameTree.frame.id, worldName: FILL_WORLD },
	)) as { executionContextId: number };
	return executionContextId;
}

/** Finds a login form's field, as a password manager does: the element, or null. */
const FIND_SOURCE = `function(role) {
  const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const inputs = [...document.querySelectorAll("input")].filter((el) => !el.disabled && !el.readOnly && shown(el));
  const password = inputs.find((el) => el.type === "password" && el.autocomplete !== "new-password") ?? inputs.find((el) => el.type === "password") ?? null;
  if (role === "password") return password;
  if (role === "otp") return inputs.find((el) => el.autocomplete === "one-time-code") ?? null;
  const before = password === null ? inputs : inputs.slice(0, inputs.indexOf(password));
  const named = before.filter((el) => /(^|\\s)(username|email)(\\s|$)/.test(el.autocomplete));
  if (named.length > 0) return named[named.length - 1];
  const texts = before.filter((el) => ["text", "email", "tel"].includes(el.type));
  return texts.length > 0 ? texts[texts.length - 1] : null;
}`;

/** Checks a field for its role, and focuses and selects it: `{ ok }` or `{ problem }`. */
const PREPARE_SOURCE = `function(role, focus) {
  const el = this;
  const field = el instanceof HTMLInputElement || (role === "secret" && el instanceof HTMLTextAreaElement);
  if (!field) return { problem: "not-input", tag: el.nodeName ? el.nodeName.toLowerCase() : "?" };
  if (el.ownerDocument !== document) return { problem: "frame" };
  if (role === "password" && el.type !== "password") return { problem: "not-password", type: el.type };
  if (el.disabled || el.readOnly) return { problem: "disabled" };
  if (focus) { el.focus(); if (typeof el.select === "function") el.select(); }
  return { ok: true, type: el.type };
}`;

/** The backend node of the field `role` finds on the page; undefined: none. */
async function findField(
	tab: BrowserTab,
	context: number,
	role: "user" | "password" | "otp",
): Promise<number | undefined> {
	const answer = (await tab.mux.devhub("Runtime.callFunctionOn", {
		executionContextId: context,
		functionDeclaration: FIND_SOURCE,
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
		void tab.mux
			.devhub("Runtime.releaseObject", { objectId })
			.catch(() => undefined);
	}
}

/** Why a field cannot take `role`, in the Agent's words; none: it can. */
function fieldProblem(
	problem: { problem?: string; type?: string; tag?: string },
	node: number,
	role: Role,
): string | undefined {
	const ref = `e${String(node)}`;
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

/**
 * Checks `node` for `role` in DevHub's world, focusing and selecting it when
 * `focus`; throws the Agent's refusal for a field that may not take it.
 */
async function prepare(
	tab: BrowserTab,
	context: number,
	node: number,
	role: Role,
	focus: boolean,
): Promise<void> {
	let objectId: string | undefined;
	try {
		const { object } = (await tab.mux.devhub("DOM.resolveNode", {
			backendNodeId: node,
			executionContextId: context,
		})) as { object: { objectId?: string } };
		objectId = object.objectId;
	} catch {
		objectId = undefined;
	}
	if (objectId === undefined)
		throw new NotTheAgentsTurn(
			`e${String(node)} はこのページにない (消えたか、フレームの中にある)。snapshot を取り直して ref を確かめてください。`,
		);
	try {
		const answer = (await tab.mux.devhub("Runtime.callFunctionOn", {
			objectId,
			functionDeclaration: PREPARE_SOURCE,
			arguments: [{ value: role }, { value: focus }],
			returnByValue: true,
		})) as {
			result: { value?: { problem?: string; type?: string; tag?: string } };
		};
		const problem = fieldProblem(answer.result.value ?? {}, node, role);
		if (problem !== undefined) throw new NotTheAgentsTurn(problem);
	} finally {
		void tab.mux
			.devhub("Runtime.releaseObject", { objectId })
			.catch(() => undefined);
	}
}

/** Focus and select `node`, and insert `text` there: DevHub's own typing. */
async function insert(
	tab: BrowserTab,
	context: number,
	node: number,
	role: Role,
	text: string,
): Promise<void> {
	await prepare(tab, context, node, role, true);
	await tab.mux.devhub("Input.insertText", { text });
}

/**
 * Refused when an Agent has touched the document: what it did, and what
 * outlives the document taken off the tab first, so that a reload is clean.
 */
async function checkClean(tab: BrowserTab, verb: string): Promise<void> {
	await tab.mux.watchDocuments();
	const touch = tab.mux.guard.touched();
	if (touch === undefined) return;
	const lasting = tab.mux.guard.takeLasting();
	const removed: string[] = [];
	for (const identifier of lasting.scripts) {
		await tab.mux
			.devhub("Page.removeScriptToEvaluateOnNewDocument", { identifier })
			.catch(() => undefined);
		removed.push(`新しいページで動くスクリプト ${identifier}`);
	}
	if (lasting.fetch) {
		await tab.mux.devhub("Fetch.disable").catch(() => undefined);
		removed.push("リクエストの横取り (Fetch)");
	}
	throw new NotTheAgentsTurn(touchedRefusal(touch, verb, removed));
}

/** After the person was asked: the page is still the one they approved for. */
function checkUnchanged(
	context: FillContext,
	origin: string,
	document: number,
	verb: string,
): void {
	if (!context.grants().includes("fill_logins"))
		throw new NotTheAgentsTurn(
			`承認を待つあいだに、マスターがこのエージェント (${context.agentName}) の「ログイン情報を入力する」の許可を外したため、入力していません。許可されるまで頼み直さないでください。`,
		);
	if (context.tab.contents.isDestroyed())
		throw new NotTheAgentsTurn(
			"承認を待つあいだにタブが閉じたため、入力していません。",
		);
	const now = (() => {
		try {
			return new URL(context.tab.contents.getURL()).origin;
		} catch {
			return "";
		}
	})();
	if (now !== origin || context.tab.mux.guard.document() !== document)
		throw new NotTheAgentsTurn(
			`承認を待つあいだにページが変わった (${origin} から ${now === "" ? "別のページ" : now} へ) ため、入力していません。ログインフォームのページで、もう一度 ${verb} してください。`,
		);
	const touch = context.tab.mux.guard.touched();
	if (touch !== undefined)
		throw new NotTheAgentsTurn(touchedRefusal(touch, verb, []));
}

// -------------------------------------------------------------------- fill

/** `browser fill-login` / `page.fillLogin`. */
export async function fillLogin(
	context: FillContext,
	request: LoginFillRequest,
): Promise<FillOutcome> {
	const credentials = checkGrant(context);
	const { tab } = context;
	const origin = originOf(tab);
	const verb = request.otp ? "fill-login --otp" : "fill-login";
	const log = (
		outcome: "ok" | "refused",
		candidate: LoginCandidate | undefined,
		detail: string,
		textLength?: number,
	) => {
		credentials.record({
			agentId: context.agentId,
			road: context.road,
			tab: tab.id,
			url: origin,
			action: verb,
			...(candidate === undefined
				? {}
				: {
						target: `${candidate.source} ${candidate.item} (${candidate.user})`,
					}),
			...(textLength === undefined ? {} : { textLength }),
			outcome,
			detail,
		});
	};
	try {
		return await refusing(async () =>
			request.otp
				? await fillCode(context, credentials, origin, log)
				: await fillPassword(context, credentials, origin, request, log),
		);
	} catch (failure: unknown) {
		if (failure instanceof NotTheAgentsTurn)
			log("refused", undefined, failure.message);
		throw failure;
	}
}

async function fillPassword(
	context: FillContext,
	credentials: Credentials,
	origin: string,
	request: LoginFillRequest,
	log: (
		outcome: "ok" | "refused",
		candidate: LoginCandidate | undefined,
		detail: string,
		textLength?: number,
	) => void,
): Promise<FillOutcome> {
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
	const document = tab.mux.guard.document();
	const approved = await credentials.approve({
		agentId: context.agentId,
		agentName: context.agentName,
		workspaceId: context.workspaceId,
		tab: tab.id,
		origin,
		kind: "login",
		...(request.user === undefined ? {} : { user: request.user }),
		candidates: list.candidates,
		...(context.gone === undefined ? {} : { gone: context.gone }),
	});
	checkUnchanged(context, origin, document, "fill-login");
	// Locked now, while it is clean: no Agent command reaches the page
	// between this check and the value in it. A failed insert leaves it
	// locked, the strict side.
	tab.mux.guard.lock([passwordNode]);
	const { chosen } = approved;
	const value = await credentials.value(
		chosen,
		`${context.agentName} の ${origin} へのログイン (${chosen.user})`,
	);
	const fresh = await world(tab);
	if (userNode !== undefined)
		await insert(tab, fresh, userNode, "user", chosen.user);
	await insert(tab, fresh, passwordNode, "password", value.reveal("fill"));
	let code = "";
	if (chosen.otp !== undefined) {
		const otpNode = await findField(tab, fresh, "otp");
		if (otpNode !== undefined) {
			tab.mux.guard.lock([otpNode]);
			// The password is in already: a code that cannot be read (an item
			// without one) is said beside it, not a failure of the fill.
			try {
				const length = await fillOtp(
					credentials,
					chosen,
					`${context.agentName} の ${origin} へのログイン (${chosen.user}) のワンタイムパスワード`,
					(text) => insert(tab, fresh, otpNode, "otp", text),
				);
				code = `、ワンタイムパスワード ${maskOf(length)}`;
			} catch (failure: unknown) {
				if (!(failure instanceof CredentialRefused)) throw failure;
				code = `。ワンタイムパスワードの欄には入れていません: ${failure.message}`;
			}
		}
		credentials.openOtp(context.agentId, tab.id, origin, chosen);
	}
	log("ok", chosen, approved.via, value.length);
	return {
		message: `### Result\nログイン情報を入力しました: user ${chosen.user}、パスワード ${maskOf(value.length)}${code}。${userNode === undefined ? "ユーザー ID の欄は見つからなかったので、ID は入れていません (要るなら type で入れる)。" : ""}送信はしていない: ログインボタンを click するか press-key Enter で送る。このページが変わるまで evaluate と CDP の直接の命令は使えない。`,
		data: {
			user: chosen.user,
			filled: true,
			passwordLength: value.length,
			source: chosen.source,
			approved: approved.via,
			...(userNode === undefined
				? {}
				: { usernameRef: `e${String(userNode)}` }),
			passwordRef: `e${String(passwordNode)}`,
		},
	};
}

async function fillCode(
	context: FillContext,
	credentials: Credentials,
	origin: string,
	log: (
		outcome: "ok" | "refused",
		candidate: LoginCandidate | undefined,
		detail: string,
		textLength?: number,
	) => void,
): Promise<FillOutcome> {
	const { tab } = context;
	const chosen = credentials.otpFor(context.agentId, tab.id, origin);
	await checkClean(tab, "fill-login --otp");
	const scope = await world(tab);
	const node = await findField(tab, scope, "otp");
	if (node === undefined)
		throw new NotTheAgentsTurn(
			`このページ (${origin}) にワンタイムパスワードの欄 (autocomplete="one-time-code") が見つからないため、コードを入力しませんでした。コードを求める画面に進んでから、2 分以内に頼んでください。`,
		);
	// Clean still, and locked at once: nothing of the Agent's runs in
	// between (`fillPassword`).
	await checkClean(tab, "fill-login --otp");
	tab.mux.guard.lock([node]);
	const length = await fillOtp(
		credentials,
		chosen,
		`${context.agentName} の ${origin} へのログイン (${chosen.user}) のワンタイムパスワード`,
		(text) => insert(tab, scope, node, "otp", text),
	);
	log("ok", chosen, "approved with its login", length);
	return {
		message: `### Result\nワンタイムパスワードを入力しました: user ${chosen.user}、コード ${maskOf(length)}。送信はしていない。`,
		data: { user: chosen.user, filled: true, codeLength: length },
	};
}

/**
 * The current code of an approved login, read from its source and put into
 * the page by `put`; masked from then on like any value. Its length.
 */
async function fillOtp(
	credentials: Credentials,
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
			`${chosen.source} からワンタイムパスワードを読めなかったため、コードを入力しませんでした (${failure instanceof Error ? failure.message : String(failure)})。`,
		);
	}
	const text = code.reveal("fill");
	credentials.redactions.add(text);
	await put(text);
	return code.length;
}

/** `browser fill-secret --ref eN <reference>`: a value of `[secrets] for_agents` into one field. */
export async function fillSecret(
	context: FillContext,
	node: number,
	element: string | undefined,
	reference: string,
): Promise<FillOutcome> {
	const credentials = checkGrant(context);
	const { tab } = context;
	const origin = originOf(tab);
	const field = element ?? `e${String(node)}`;
	let candidate: LoginCandidate | undefined;
	const log = (
		outcome: "ok" | "refused",
		detail: string,
		textLength?: number,
	) => {
		credentials.record({
			agentId: context.agentId,
			road: context.road,
			tab: tab.id,
			url: origin,
			action: "fill-secret",
			target: `${reference} → ${field}`,
			...(textLength === undefined ? {} : { textLength }),
			outcome,
			detail,
		});
	};
	try {
		return await refusing(async () => {
			candidate = credentials.secretCandidate(reference, origin);
			await checkClean(tab, "fill-secret");
			const scope = await world(tab);
			await prepare(tab, scope, node, "secret", false);
			const document = tab.mux.guard.document();
			const approved = await credentials.approve({
				agentId: context.agentId,
				agentName: context.agentName,
				workspaceId: context.workspaceId,
				tab: tab.id,
				origin,
				kind: "secret",
				candidates: [candidate],
				field,
				...(context.gone === undefined ? {} : { gone: context.gone }),
			});
			checkUnchanged(context, origin, document, "fill-secret");
			// Locked while clean (`fillPassword`).
			tab.mux.guard.lock([node]);
			const value = await credentials.value(
				candidate,
				`${context.agentName} の ${origin} の欄 ${field}`,
			);
			await insert(tab, await world(tab), node, "secret", value.reveal("fill"));
			log("ok", approved.via, value.length);
			return {
				message: `### Result\n${candidate.item} を ${field} に入力しました: ${maskOf(value.length)}。送信はしていない。このページが変わるまで evaluate と CDP の直接の命令は使えない${(await shownAsText(tab, node)) ? "。この欄は値を伏せずに表示するので、このページが変わるまでスクリーンショットも撮れない" : ""}。`,
				data: {
					ref: reference,
					field: `e${String(node)}`,
					filled: true,
					length: value.length,
					approved: approved.via,
				},
			};
		});
	} catch (failure: unknown) {
		if (failure instanceof NotTheAgentsTurn) log("refused", failure.message);
		throw failure;
	}
}

// -------------------------------------------------------------- screenshot

/** Whether a field DevHub filled shows its value as text now (a "show password" toggle). */
async function shownAsText(tab: BrowserTab, node: number): Promise<boolean> {
	try {
		const scope = await world(tab);
		const { object } = (await tab.mux.devhub("DOM.resolveNode", {
			backendNodeId: node,
			executionContextId: scope,
		})) as { object: { objectId?: string } };
		if (object.objectId === undefined) return false;
		try {
			const answer = (await tab.mux.devhub("Runtime.callFunctionOn", {
				objectId: object.objectId,
				functionDeclaration:
					"function(){ return this.isConnected && this.type !== 'password'; }",
				returnByValue: true,
			})) as { result: { value?: unknown } };
			return answer.result.value === true;
		} finally {
			void tab.mux
				.devhub("Runtime.releaseObject", { objectId: object.objectId })
				.catch(() => undefined);
		}
	} catch {
		// The field went with its document: nothing of it is drawn.
		return false;
	}
}

/**
 * Why a screenshot of the tab is refused now: a field DevHub filled a
 * secret into is not `type=password` (an image cannot be masked). None:
 * it may be taken.
 */
export async function screenshotRefusal(
	tab: BrowserTab,
): Promise<string | undefined> {
	for (const node of tab.mux.guard.filled())
		if (await shownAsText(tab, node))
			return `このページでシークレットを入力した欄 (e${String(node)}) が、いま値を伏せずに表示しているため、スクリーンショットは撮りません (画像の中の値は伏せられないため)。欄を伏せた表示に戻すか (「パスワードを表示」を切る)、別のページに移ってから撮ってください。`;
	return undefined;
}
