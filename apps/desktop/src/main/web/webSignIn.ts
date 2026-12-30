/**
 * Main's half of Settings → Phone (`ipc/web.ts`).
 *
 * Only the Settings window is answered: a code is shown on this machine, to
 * whoever is at it. It goes in the address's fragment (`SIGN_IN_FRAGMENT`), so
 * no proxy or log in front of DevHub sees it.
 */

import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import { SETTINGS_HEADINGS, PHONE_PAGE } from "../../model/settingsSections.js";
import { settingsPath } from "../../model/menuPath.js";
import { SIGN_IN_FRAGMENT } from "../../ipc/webWire.js";
import { failureText } from "../../model/failure.js";
import { timeLength } from "../../model/amounts.js";
import { drawnLine } from "../../model/notice.js";
import type { WebContents } from "electron";
import { failureReason } from "../failureReason.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import { changed } from "../pageStates.js";
import type { PhonePage } from "./phonePage.js";
import qrcode from "qrcode-generator";
import type { WebConfig } from "../../model/configTables/web.js";
import {
	WEB_SIGN_IN_CALLS,
	type WebCodeWire,
	type WebStatusWire,
} from "../../ipc/web.js";
import {
	isLoopback,
	isTailscaleAddress,
	isTailscaleName,
} from "../../model/webHost.js";
import { withPort } from "./webAddresses.js";
import { RECHECK_MS, type WebListening } from "./webServer.js";
import type { WebSessions } from "./webSessions.js";
import { Refusal } from "../../model/refusal.js";
import { LOOPBACK } from "../loopback.js";

const NOT_FROM_A_PHONE = "スマートフォンからは開けません。";

/** What Settings → Phone is drawn from, as DevHub runs now. */
export interface WebSignInState {
	readonly config: WebConfig;
	/** Why the file's `[web] host` was refused, when it was (`model/webHost.ts`). */
	readonly hostRefused?: string;
	/** Where it answers while it is on, by the settings and the machine's addresses now. */
	readonly addresses: readonly string[];
	/** While it runs. */
	readonly listening?: WebListening;
	readonly sessions: WebSessions;
	/** Why it is not served as the settings say. */
	readonly problem?: string;
}

/** Where the server listens, if on one address at least. */
function answering({ listening }: WebSignInState): WebListening | undefined {
	return listening?.addresses.length === 0 ? undefined : listening;
}

function failureWords(listening: WebListening | undefined): string[] {
	return (listening?.failures ?? []).map(
		({ address, reason }) =>
			`${withPort(address, listening?.port ?? 0)} で待ち受けられません: ${reason}。${timeLength(RECHECK_MS)}ごとに試し直しています。`,
	);
}

function notRunning(state: WebSignInState): string {
	return (
		state.problem ??
		(failureWords(state.listening).join(" ") ||
			`${PHONE_PAGE}は、DevHub の起動中と終了中には動きません。`)
	);
}

/** What connecting to Tailscale does while only this machine is listened on, as far as its verb. */
const LISTENS_THERE_TOO = `Tailscale を起動して接続すると、${timeLength(RECHECK_MS)}以内にそのアドレスでも待ち受け`;

export function opensWords({
	config,
	addresses,
}: Pick<WebSignInState, "config" | "addresses">): string {
	const at = (which: (address: string) => boolean) =>
		addresses
			.filter(which)
			.map((each) => withPort(each, config.port))
			.join("、");
	const here = at(isLoopback);
	const tailscale = at((address) => !isLoopback(address));
	const where =
		tailscale === ""
			? `このマシンの中（${here}）だけで待ち受ける。${config.host === undefined ? `${LISTENS_THERE_TOO}る。` : ""}`
			: here === ""
				? `Tailscale（${tailscale}）だけで待ち受ける。`
				: `このマシンの中（${here}）と Tailscale（${tailscale}）だけで待ち受ける。`;
	return `${where}使うには、ここに出す QR コードでのサインインが必要。`;
}

const HERE_ONLY = "このマシンの中でだけ待ち受けています";

/**
 * `[web] url`, or the server's own, a Tailscale one before the loopback; with a
 * warning when a phone could not open it, or when the `[web] host` in the file
 * is refused.
 */
export function pageAddress(
	config: WebConfig,
	listening: WebListening,
	hostRefused?: string,
): { readonly url: string; readonly warning?: string } {
	const own =
		listening.addresses.find((address) => !isLoopback(address)) ??
		listening.addresses[0] ??
		LOOPBACK;
	const url =
		config.url?.replace(/\/+$/, "") ??
		`http://${withPort(own, listening.port)}`;
	if (hostRefused !== undefined) {
		// The `[web] url` may be `tailscale serve`'s (below).
		return {
			url,
			warning:
				config.url === undefined
					? `${NOT_FROM_A_PHONE}${hostRefused}`
					: hostRefused,
		};
	}
	const onTailscale = [
		...listening.addresses,
		...listening.failures.map((each) => each.address),
	].some(isTailscaleAddress);
	if (config.url !== undefined) {
		// `tailscale serve` reaches the loopback, but only while Tailscale is up.
		return config.host === undefined &&
			!onTailscale &&
			isTailscaleName(URL.parse(url)?.hostname ?? "")
			? {
					url,
					warning: `このマシンに Tailscale のアドレスがありません。Tailscale が切断されていると、${NOT_FROM_A_PHONE}Tailscale を起動して接続してください。`,
				}
			: { url };
	}
	if (!isLoopback(own)) return { url };
	if (config.host !== undefined) {
		return {
			url,
			warning: `${NOT_FROM_A_PHONE}${SETTINGS_FILE_NAME} の [web] host が "${config.host}" なので、${HERE_ONLY}。host の行を消して設定を再読み込みすると、Tailscale のアドレスでも待ち受けます。tailscale serve を使うなら、[web] url にその https のアドレスを設定してください。`,
		};
	}
	// One found and not listened on is said as that failure.
	if (onTailscale) return { url, warning: NOT_FROM_A_PHONE };
	return {
		url,
		warning: `${NOT_FROM_A_PHONE}このマシンに Tailscale のアドレスがないので、${HERE_ONLY}。${LISTENS_THERE_TOO}ます。`,
	};
}

function together(
	...said: readonly (string | undefined)[]
): string | undefined {
	const there = said.filter((each) => each !== undefined);
	return there.length === 0 ? undefined : there.join(" ");
}

export function qrModules(text: string): string[] {
	const code = qrcode(0, "M");
	code.addData(text, "Byte");
	code.make();
	const size = code.getModuleCount();
	const rows: string[] = [];
	for (let row = 0; row < size; row++) {
		let line = "";
		for (let column = 0; column < size; column++) {
			line += code.isDark(row, column) ? "1" : "0";
		}
		rows.push(line);
	}
	return rows;
}

export function webStatus(state: WebSignInState): WebStatusWire {
	const { config, sessions } = state;
	const { enabled } = config;
	const listening = enabled ? answering(state) : undefined;
	const address =
		listening === undefined
			? undefined
			: pageAddress(config, listening, state.hostRefused);
	const problem = together(
		...(listening !== undefined
			? [address?.warning, ...failureWords(listening)]
			: [state.hostRefused, enabled ? notRunning(state) : state.problem]),
		sessions.problem === undefined ? undefined : drawnLine(sessions.problem),
	);
	return {
		enabled,
		opens: opensWords(state),
		...(listening === undefined
			? {}
			: {
					listening: listening.addresses.map((each) =>
						withPort(each, listening.port),
					),
				}),
		...(address === undefined ? {} : { url: address.url }),
		...(problem === undefined ? {} : { problem }),
		sessions: sessions.list().map(({ createdAt, expiresAt }) => ({
			createdAt,
			expiresAt,
		})),
	};
}

export function showCode(state: WebSignInState): WebCodeWire {
	if (!state.config.enabled)
		throw new Refusal(
			`${PHONE_PAGE}はオフです。${settingsPath("General", SETTINGS_HEADINGS.phone)} でオンにしてください。`,
		);
	const listening = answering(state);
	if (listening === undefined) throw new Refusal(notRunning(state));
	const address = pageAddress(state.config, listening, state.hostRefused);
	const { code, expiresAt } = state.sessions.mintCode();
	const url = `${address.url}/${SIGN_IN_FRAGMENT}${code}`;
	return { url, page: address.url, expiresAt, modules: qrModules(url) };
}

function signOutAll(sessions: WebSessions): void {
	try {
		sessions.endAll();
	} catch (error) {
		throw new Refusal(
			`the sign-ins ended are still in the file: ${failureText(error)}`,
			`すべてのスマートフォンをサインアウトしましたが、それを保存できませんでした。DevHub を起動し直すと元に戻ることがあります: ${failureReason(error, "the phones signed out are still in the file")}`,
			{ cause: error },
		);
	}
}

export function registerWebSignInIpc(options: {
	readonly pageIpc: PageAnswers;
	readonly settingsPage: () => WebContents | undefined;
	readonly page: Pick<PhonePage, "state" | "onChanged">;
	readonly sessions: WebSessions;
}): void {
	const { page, sessions } = options;
	page.onChanged(() => {
		changed(WEB_SIGN_IN_CALLS.onStatus);
	});
	answerCalls(
		options.pageIpc,
		WEB_SIGN_IN_CALLS,
		{
			onStatus: async () => webStatus(await page.state()),
			showCode: async () => showCode(await page.state()),
			signOutAll: () => {
				signOutAll(sessions);
			},
		},
		options.settingsPage,
	);
}
