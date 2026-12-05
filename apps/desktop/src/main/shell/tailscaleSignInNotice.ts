/**
 * A machine's Tailscale sign-in, as the notice a person answers.
 *
 * The fact is the runtime's (`SshRuntime#tailscaleSignIn`,
 * `runtime/tailscaleCheck.ts`); this is only how it is said, and which
 * buttons go with it. One notice per machine, keyed by the machine, so two
 * Workspaces on one host are one notice — and the runtime already holds one
 * sign-in per host, so there is only ever one to say. It stays on screen
 * while it stands (`stays`): the person is the one it is waiting for, and a
 * notice the clock had put away would be a connection waiting in silence.
 */

import {
	appConditionIdentity,
	type NoticeRetirementWire,
} from "../../ipc/appShell.js";
import type { AppConditionWire } from "../../ipc/contract.js";
import type { RuntimeId } from "../runtime/runtime.js";
import {
	isTailscaleHost,
	type TailscaleSignIn,
	withoutLinks,
} from "../runtime/tailscaleCheck.js";

/**
 * The notice's slot: one per machine and state. Per state, because a
 * person who put the waiting notice away has not put away the news that
 * the sign-in then failed — and a slot put away stays away until its
 * source retracts it, which would leave the failure, and its Sign In
 * Again, with no way onto the screen.
 */
export function tailscaleSignInSource(
	machine: RuntimeId,
	kind: TailscaleSignIn["kind"],
): string {
	return `tailscale-sign-in-${kind}:${machine}`;
}

/** Which machine a notice's source names, if it is one of these. */
export function tailscaleSignInMachine(source: string): RuntimeId | undefined {
	const match = /^tailscale-sign-in-(?:waiting|failed):(.+)$/u.exec(source);
	return match?.[1] as RuntimeId | undefined;
}

/** What a notice's buttons ask of the runtime. */
export type TailscaleSignInAction = "open" | "cancel" | "retry";

export function isTailscaleSignInAction(
	action: string,
): action is TailscaleSignInAction {
	return action === "open" || action === "cancel" || action === "retry";
}

export function tailscaleSignInCondition(
	machine: RuntimeId,
	signIn: TailscaleSignIn,
): AppConditionWire {
	const source = tailscaleSignInSource(machine, signIn.kind);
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
					: ` The sign-in page is on ${host ?? ""}, which is not ` +
						`tailscale.com: open it only if that is your own control server.`;
			return {
				source,
				summary:
					(signIn.withinSeconds === undefined
						? `Waiting for Tailscale sign-in: ${signIn.host} asks you to sign ` +
							`in again before DevHub can connect.`
						: `Waiting for Tailscale sign-in: ${signIn.host} checks DevHub's ` +
							`connection a second time. Approve within ` +
							`${String(signIn.withinSeconds)} seconds: ssh waits no longer.`) +
					elsewhere,
				// Tailscale's own words, URL and all — and when no URL could be
				// read from them, the words are all there is to go on.
				detail:
					signIn.url === undefined
						? `DevHub could not find a sign-in link in what Tailscale said:\n${withoutLinks(signIn.said, { bare: false })}`
						: signIn.said,
				actions: [
					...(signIn.url === undefined
						? []
						: [{ action: "open", label: `Open ${to ?? ""}` }]),
					{ action: "cancel", label: "Cancel" },
				],
				stays: true,
			};
		}
		case "failed":
			return {
				source,
				summary:
					`DevHub stopped connecting to ${signIn.host}: the Tailscale ` +
					`sign-in did not finish.`,
				detail: signIn.reason,
				actions: [{ action: "retry", label: "Sign In Again" }],
				stays: true,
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
	/** Put a condition up, move it, or take it down (no summary). */
	readonly set: (condition: AppConditionWire) => void;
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
	#sources: ReadonlySet<string> = new Set();
	/** Standing notices the page put away, by source (`retired`). */
	readonly #putAway = new Set<string>();

	constructor(options: TailscaleSignInNoticesOptions) {
		this.#options = options;
	}

	reconcile(): void {
		const standing = new Set<string>();
		for (const holder of this.#options.holders()) {
			const signIn = holder.tailscaleSignIn();
			if (signIn === undefined) continue;
			const condition = tailscaleSignInCondition(holder.id, signIn);
			standing.add(condition.source);
			this.#options.set(condition);
			this.#options.standing(holder.id);
		}
		for (const source of this.#sources) {
			if (standing.has(source)) continue;
			this.#options.set({ source });
			// Taken down: its coming back is news, put away or not.
			this.#putAway.delete(source);
		}
		this.#sources = standing;
	}

	/**
	 * The page took a notice off screen. One of these, put away by the
	 * person (or a clock), is remembered as put away until its slot is
	 * taken down — the page keeps it away from a repeat, and `again` is
	 * what brings it back.
	 */
	retired(identity: string, reason: NoticeRetirementWire): void {
		if (reason !== "person" && reason !== "timeout") return;
		const source = this.#sourceOf(identity);
		if (source !== undefined && this.#sources.has(source)) {
			this.#putAway.add(source);
		}
	}

	/**
	 * The person went to `machine` — opened a Workspace on it, or chose one
	 * — while its sign-in stands, and its notice was put away: the notice
	 * comes back on screen. Taken down and put up again, because a notice
	 * put away is kept away from a repeat, and this is not a repeat but the
	 * person arriving where it is the answer. Both waiting and not finished.
	 * A notice still on screen is left as it is.
	 */
	again(machine: RuntimeId): void {
		const signIn = this.#options
			.holders()
			.find((each) => each.id === machine)
			?.tailscaleSignIn();
		if (signIn === undefined) return;
		const source = tailscaleSignInSource(machine, signIn.kind);
		if (!this.#putAway.has(source)) return;
		this.#options.set({ source });
		this.#sources = new Set(
			[...this.#sources].filter((each) => each !== source),
		);
		this.#putAway.delete(source);
		this.reconcile();
	}

	#sourceOf(identity: string): string | undefined {
		const prefix = appConditionIdentity("");
		return identity.startsWith(prefix)
			? identity.slice(prefix.length)
			: undefined;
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
	 * A button on one of these notices. The page sends the source and the
	 * button's name and nothing else: the link a sign-in opens is read here,
	 * from the machine that holds it, never taken from the page.
	 */
	action(source: string, action: string): void {
		const machine = tailscaleSignInMachine(source);
		const holder = this.#options.holders().find((each) => each.id === machine);
		if (holder === undefined || !isTailscaleSignInAction(action)) {
			console.warn(
				`[devhub] a notice asked for ${action} on ${source}, which has no such button`,
			);
			return;
		}
		switch (action) {
			case "open":
				openSignInPage(holder.id, holder, this.#options.openExternal);
				return;
			case "cancel":
				holder.cancelTailscaleSignIn();
				return;
			case "retry":
				holder.retryTailscaleSignIn().catch((failure: unknown) => {
					this.#options.unreachable(holder.id, failure);
				});
				return;
		}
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
