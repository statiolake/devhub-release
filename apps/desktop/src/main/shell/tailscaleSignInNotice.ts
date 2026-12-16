/**
 * A machine's Tailscale sign-in, as the notice a person answers.
 *
 * The fact is the runtime's (`SshRuntime#tailscaleSignIn`,
 * `runtime/tailscaleCheck.ts`); this is only how it is said, and which
 * buttons go with it. One notice per machine, keyed by the machine, so two
 * Workspaces on one host are one notice — and the runtime already holds one
 * sign-in per host, so there is only ever one to say. A sign-in waiting is
 * a notice bound to its condition (`NoticeBoard.conditions`): on screen
 * exactly while it waits, since the person is the one it is waiting for,
 * and a notice put away would be a connection waiting in silence. One that
 * failed is a fact, said once and kept in the history.
 */

import type { ConditionNotice, Notice } from "./noticeBoard.js";
import type { RuntimeId } from "../runtime/runtime.js";
import {
	isTailscaleHost,
	type TailscaleSignIn,
	withoutLinks,
} from "../runtime/tailscaleCheck.js";

/**
 * The notice's key: one per machine and state. Per state, because the
 * sign-in failing after the person put the waiting notice away is news, a
 * toast of its own, with its Sign In Again.
 */
export function tailscaleSignInKey(
	machine: RuntimeId,
	kind: TailscaleSignIn["kind"],
): string {
	return `tailscale-sign-in-${kind}:${machine}`;
}

/** What a sign-in's buttons do to the machine that holds it. */
export interface SignInButtons {
	readonly open: () => void;
	readonly cancel: () => void;
	readonly retry: () => void;
}

/** A sign-in's notice: bound to its waiting, or the fact of its failure. */
export type SignInNotice =
	| { readonly bound: true; readonly notice: ConditionNotice }
	| {
			readonly bound: false;
			readonly notice: Notice & { readonly key: string };
	  };

export function tailscaleSignInNotice(
	machine: RuntimeId,
	signIn: TailscaleSignIn,
	buttons: SignInButtons,
): SignInNotice {
	const key = tailscaleSignInKey(machine, signIn.kind);
	switch (signIn.kind) {
		case "waiting": {
			// The page the button opens, by name, as the address bar would say
			// it — and said outright when it is not Tailscale's own.
			const host =
				signIn.url === undefined ? undefined : new URL(signIn.url).host;
			const to = host === undefined ? undefined : buttonHost(host);
			// The warning names the host whole: it is the place to read it.
			const elsewhere =
				signIn.url === undefined || isTailscaleHost(signIn.url)
					? ""
					: `サインインページは tailscale.com ではなく ${host ?? ""} にあります。` +
						`自分のコントロールサーバーである場合だけ開いてください。`;
			// Tailscale's own words are the program's: they are the detail only
			// when no link could be read from them, and they are all there is
			// to go on.
			const said =
				signIn.url === undefined
					? `サインインのリンクを読み取れませんでした。Tailscale の表示は次のとおりです。\n${withoutLinks(signIn.said, { bare: false })}`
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
					// Nothing failed: the machine waits on the person, and the
					// notice with it.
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
					summary: `Tailscale のサインインが完了しなかったため、${signIn.host} への接続を中止しました。`,
					technical: signIn.reason,
					actions: [{ label: "再サインイン", run: buttons.retry }],
				},
			};
	}
}

/** What of a machine the notices read and act on: an `SshRuntime`. */
export interface SignInHolder {
	readonly id: RuntimeId;
	/** The sign-in as it stands, link and all. */
	tailscaleSignIn(): TailscaleSignIn | undefined;
	cancelTailscaleSignIn(): void;
	/** Rejects with a failure the network gave, which was not latched. */
	retryTailscaleSignIn(): Promise<void>;
}

export interface TailscaleSignInNoticesOptions {
	/** Every machine there is now; one let go of is not among them. */
	readonly holders: () => readonly SignInHolder[];
	/** Say a failed sign-in, and take it down when it is over (`noticeBoard.ts`). */
	readonly report: (notice: Notice) => void;
	readonly resolve: (key: string) => void;
	/** The sign-ins waiting now, each bound to its waiting (`NoticeBoard.conditions`). */
	readonly waiting: (notices: readonly ConditionNotice[]) => void;
	/** Put a failed sign-in's toast back on screen. */
	readonly again: (key: string) => void;
	readonly openExternal: (url: string) => Promise<void>;
	/**
	 * A machine whose sign-in stands: what else says it is not answering
	 * says the same thing worse, and is to go (`machineConditions`).
	 */
	readonly standing: (machine: RuntimeId) => void;
	/**
	 * Sign In Again could not reach the machine. Its notice is gone and no
	 * latch takes its place, so the press is answered here — as the
	 * machine's "not answering" — or it would have been answered by nothing.
	 */
	readonly unreachable: (machine: RuntimeId, failure: unknown) => void;
}

/**
 * Every machine's Tailscale sign-in, onto the notices, and the notices'
 * buttons back onto the machines. Reconciled whole from the machines each
 * time one of them moves, so a notice stands exactly as long as its sign-in
 * does — a machine let go of included, which is no longer among them.
 */
export class TailscaleSignInNotices {
	readonly #options: TailscaleSignInNoticesOptions;
	#keys: ReadonlySet<string> = new Set();

	constructor(options: TailscaleSignInNoticesOptions) {
		this.#options = options;
	}

	reconcile(): void {
		const standing = new Set<string>();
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
			else {
				standing.add(said.notice.key);
				this.#options.report(said.notice);
			}
			this.#options.standing(holder.id);
		}
		this.#options.waiting(waiting);
		for (const key of this.#keys)
			if (!standing.has(key)) this.#options.resolve(key);
		this.#keys = standing;
	}

	/**
	 * The person went to `machine` — opened a Workspace on it, or chose one
	 * — while its sign-in failed: its toast comes back on screen if it had
	 * been put away, because this is the person arriving where it is the
	 * answer. One waiting is on screen while it waits.
	 */
	again(machine: RuntimeId): void {
		const signIn = this.#options
			.holders()
			.find((each) => each.id === machine)
			?.tailscaleSignIn();
		if (signIn === undefined) return;
		this.#options.again(tailscaleSignInKey(machine, signIn.kind));
	}

	/** Whether `machine` has a sign-in standing: waiting, or not finished. */
	stands(machine: RuntimeId): boolean {
		return (
			this.#options
				.holders()
				.find((each) => each.id === machine)
				?.tailscaleSignIn() !== undefined
		);
	}

	/**
	 * The buttons, on the machine that holds the sign-in: the link Open
	 * opens is read from it when pressed, never kept in the notice.
	 */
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

/** The longest host a button names before it is cut. */
const BUTTON_HOST_CHARS = 40;

/**
 * The page's host, port and all, as a button can hold it: its end kept,
 * because the end is what a host is — `login.tailscale.com.…evil.example`
 * cut at its start would read as Tailscale's.
 */
function buttonHost(host: string): string {
	return host.length <= BUTTON_HOST_CHARS
		? host
		: `…${host.slice(-(BUTTON_HOST_CHARS - 1))}`;
}

/**
 * The link Open Sign-In opens: the runtime's own, whole — never the
 * reading's, which has it cut to its host — and only an `https:` one.
 */
export function signInPageToOpen(
	runtime: Pick<SignInHolder, "tailscaleSignIn">,
): string | undefined {
	const signIn = runtime.tailscaleSignIn();
	const url = signIn?.kind === "waiting" ? signIn.url : undefined;
	return url?.startsWith("https://") === true ? url : undefined;
}

/**
 * Open the sign-in page in the browser, saying so when it cannot: an error
 * from the browser may quote the link, which the log has cut to its host.
 */
export function openSignInPage(
	machine: string,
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
				withoutLinks(error instanceof Error ? error.message : String(error)),
		);
	});
}
