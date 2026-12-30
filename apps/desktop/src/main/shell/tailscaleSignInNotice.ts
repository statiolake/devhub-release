/**
 * A machine's Tailscale sign-in (`runtime/tailscaleCheck.ts`), as the notice a
 * person answers. A sign-in waiting is on screen exactly while it waits: put
 * away, it would be a connection waiting in silence. One that failed is a fact,
 * said once and kept in the history.
 */

import { endTo } from "../../model/cutText.js";
import { SIGN_IN_AGAIN_LABEL } from "../../model/noticeWords.js";
import { signInUnfinished } from "../runtime/sshFailures.js";
import type { MachineId } from "../../model/machineId.js";
import type { Runtime } from "../runtime/runtime.js";
import type { ConditionNotice, FactNotice } from "./noticeBoard.js";
import {
	isTailscaleHost,
	type TailscaleSignIn,
} from "../runtime/tailscaleCheck.js";
import {
	withoutLinks,
	failureWithoutLinks,
	TAILSCALE_DOMAIN,
} from "../../model/withoutLinks.js";

/**
 * One per machine and state: the sign-in failing after the person put the
 * waiting notice away is news, a toast of its own.
 */
export function tailscaleSignInKey(
	machine: MachineId,
	kind: TailscaleSignIn["kind"],
): string {
	return `tailscale-sign-in-${kind}:${machine}`;
}

export interface SignInButtons {
	readonly open: () => void;
	readonly cancel: () => void;
	readonly retry: () => void;
}

export type SignInNotice =
	| { readonly bound: true; readonly notice: ConditionNotice }
	| { readonly bound: false; readonly notice: FactNotice };

export function tailscaleSignInNotice(
	machine: MachineId,
	signIn: TailscaleSignIn,
	buttons: SignInButtons,
): SignInNotice {
	const key = tailscaleSignInKey(machine, signIn.kind);
	switch (signIn.kind) {
		case "waiting": {
			// By name, as the address bar would say it.
			const host =
				signIn.url === undefined ? undefined : new URL(signIn.url).host;
			const to = host === undefined ? undefined : buttonHost(host);
			// The host whole: this is the place to read it.
			const elsewhere =
				signIn.url === undefined || isTailscaleHost(signIn.url)
					? ""
					: `サインインページは ${TAILSCALE_DOMAIN} ではなく ${host ?? ""} にあります。` +
						`自分のコントロールサーバーである場合だけ開いてください。`;
			// The program's own words are the detail only when no link could be read
			// from them, and they are all there is to go on.
			const said =
				signIn.url === undefined
					? `サインインのリンクを読み込めませんでした。Tailscale の表示は次のとおりです。\n${withoutLinks(signIn.said, { bare: false })}`
					: undefined;
			const within =
				signIn.withinSeconds === undefined
					? undefined
					: `${String(signIn.withinSeconds)} 秒以内に承認してください。それを過ぎると接続を中止します。`;
			const detail = [within, elsewhere, said]
				.filter((part) => part !== undefined && part !== "")
				.join("\n");
			return {
				bound: true,
				notice: {
					key,
					// Nothing failed: the machine waits on the person.
					level: "info",
					summary:
						signIn.withinSeconds === undefined
							? `${signIn.host} に接続するには、Tailscale への再サインインが必要です。`
							: `${signIn.host} が Tailscale で DevHub の接続を確認しています。`,
					...(detail === "" ? {} : { detail }),
					...(signIn.url === undefined ? {} : { technical: signIn.said }),
					actions: [
						{ label: "キャンセル", run: buttons.cancel },
						...(signIn.url === undefined
							? []
							: [{ label: `${to ?? ""} を開く`, run: buttons.open }]),
					],
				},
			};
		}
		case "failed":
			return {
				bound: false,
				notice: {
					key,
					kind: "tailscale-sign-in-failed",
					summary: signInUnfinished(signIn.host),
					technical: signIn.reason,
					actions: [{ label: SIGN_IN_AGAIN_LABEL, run: buttons.retry }],
				},
			};
	}
}

export type SignInHolder = Pick<
	Runtime,
	"id" | "tailscaleSignIn" | "cancelTailscaleSignIn" | "retryTailscaleSignIn"
>;

export interface TailscaleSignInNoticesOptions {
	readonly holders: () => readonly SignInHolder[];
	/** Each stands until it is over. */
	readonly failed: (notices: readonly FactNotice[]) => void;
	readonly waiting: (notices: readonly ConditionNotice[]) => void;
	readonly again: (key: string) => void;
	readonly openExternal: (url: string) => Promise<void>;
	/**
	 * A machine whose sign-in stands: what else says it is not answering says the
	 * same thing worse, and is to go (`MachineReach`).
	 */
	readonly standing: (machine: MachineId) => void;
	/**
	 * Sign In Again could not reach the machine. Its notice is gone and no latch
	 * takes its place, so without this nothing would answer the press.
	 */
	readonly unreachable: (machine: MachineId, failure: unknown) => void;
}

/**
 * Every machine's Tailscale sign-in, onto the notices. Reconciled whole from
 * the machines each time one of them moves, so a notice stands exactly as long
 * as its sign-in does; a machine let go of is no longer among them.
 */
export class TailscaleSignInNotices {
	readonly #options: TailscaleSignInNoticesOptions;

	constructor(options: TailscaleSignInNoticesOptions) {
		this.#options = options;
	}

	reconcile(): void {
		const failed: FactNotice[] = [];
		const waiting: ConditionNotice[] = [];
		for (const holder of this.#options.holders()) {
			const signIn = holder.tailscaleSignIn();
			if (signIn === undefined) continue;
			const said = tailscaleSignInNotice(
				holder.id,
				signIn,
				this.#buttons(holder),
			);
			if (said.bound) waiting.push(said.notice);
			else failed.push(said.notice);
			this.#options.standing(holder.id);
		}
		this.#options.waiting(waiting);
		this.#options.failed(failed);
	}

	/**
	 * The person went to `machine`, opening or choosing a Workspace on it: a
	 * failed sign-in's toast they had put away is the answer there, and comes
	 * back.
	 */
	again(machine: MachineId): void {
		const signIn = this.#signIn(machine);
		if (signIn === undefined) return;
		this.#options.again(tailscaleSignInKey(machine, signIn.kind));
	}

	/** Waiting, or not finished. */
	stands(machine: MachineId): boolean {
		return this.#signIn(machine) !== undefined;
	}

	#signIn(machine: MachineId) {
		return this.#options
			.holders()
			.find((each) => each.id === machine)
			?.tailscaleSignIn();
	}

	/** The link is read when the button is pressed, never kept in the notice. */
	#buttons(holder: SignInHolder): SignInButtons {
		return {
			open: () => {
				openSignInPage(holder.id, holder, this.#options.openExternal);
			},
			cancel: () => {
				holder.cancelTailscaleSignIn();
			},
			retry: () => {
				holder.retryTailscaleSignIn().catch((failure: unknown) => {
					this.#options.unreachable(holder.id, failure);
				});
			},
		};
	}
}

const BUTTON_HOST_CHARS = 40;

/**
 * Its end kept, because the end is what a host is:
 * `login.tailscale.com.…evil.example` cut there would read as Tailscale's.
 */
function buttonHost(host: string): string {
	return endTo(host, BUTTON_HOST_CHARS);
}

/**
 * The runtime's own link, whole (the reading's is cut to its host), and only an
 * `https:` one.
 */
export function signInPageToOpen(
	runtime: Pick<SignInHolder, "tailscaleSignIn">,
): string | undefined {
	const signIn = runtime.tailscaleSignIn();
	const url = signIn?.kind === "waiting" ? signIn.url : undefined;
	return url?.startsWith("https://") === true ? url : undefined;
}

/** An error from the browser may quote the link: the log has it cut to its host. */
export function openSignInPage(
	machine: MachineId,
	runtime: Pick<SignInHolder, "tailscaleSignIn">,
	openExternal: (url: string) => Promise<void>,
): void {
	const url = signInPageToOpen(runtime);
	if (url === undefined) {
		const signIn = runtime.tailscaleSignIn();
		console.warn(
			`[devhub] the Tailscale sign-in page for ${machine} was asked ` +
				`for, and there is ${signIn?.kind === "waiting" ? "no https link in it" : "no sign-in waiting"}`,
		);
		return;
	}
	void openExternal(url).catch((error: unknown) => {
		console.error(
			`[devhub] could not open the Tailscale sign-in page for ${machine}: ` +
				failureWithoutLinks(error),
		);
	});
}
