/**
 * One act of an Agent on the browser, whichever road it came by: a verb
 * (`driver.ts`), a call of a script's (`script.ts`) or a CDP command
 * (`cdpEndpoint.ts`). May this Agent act, does the person have the browser,
 * then the act, then what came of it in the log: asked, held and written
 * here only, so a road has nothing of these to forget.
 *
 * Every refusal and every failure is logged, with what the Agent was told.
 * What an act was given is not: a road names what its log line says of it
 * (`target`, `textLength`), never its parameters, and what the log says is
 * masked as it is written (`AuditLog.record`).
 */

import type { AgentId } from "../../model/ids.js";
import { keeps } from "../../model/browserContainer.js";
import { failureText } from "../../model/failure.js";
import type { AgentRoad, AuditEntry, AuditLog } from "./audit.js";
import { NotTheAgentsTurn } from "./control.js";
import { NotAllowed } from "./policy.js";
import { pageOf, type BrowserTab, type WorkspaceBrowser } from "./types.js";

/** What an act is, in its log line. */
interface Named {
	readonly agentId: AgentId;
	readonly road: AgentRoad;
	readonly action: string;
	readonly target?: string;
	readonly textLength?: number;
	/** Part of another act or of a client's own bookkeeping: logged only when nothing came of it. */
	readonly quiet?: boolean;
}

export interface AgentAct extends Named {
	/** The act in the pane's words; its action and target when absent. */
	readonly label?: string;
	/**
	 * While the person has the browser: refused, told to wait for them; or
	 * held until they hand it back; or done all the same, since it only
	 * watches.
	 */
	readonly person: "refused" | "waits" | "goes on";
	/** An Agent with no grant may too: it says what it may do. */
	readonly free?: boolean;
}

/** What an act under way tells of itself. */
export interface Doing {
	/** It acts on this tab: the Agent operates the page from here. */
	on(tab: BrowserTab): void;
	/** It is about this tab, and leaves its page alone. */
	about(tab: BrowserTab, detail?: string): void;
	/** It is, or a part of it is, on a page nothing is kept of: its line is this run's only. */
	unkept(): void;
	/** Answered as if done, because its client needs that; nothing was, for this reason. */
	unheeded(why: string): void;
}

/** One act of an Agent's: `run`, when it may, and the log of what came of it. */
export function act<T>(
	browser: WorkspaceBrowser,
	asked: AgentAct,
	run: (doing: Doing) => Promise<T>,
): Promise<T> {
	const { control } = browser;
	const label =
		asked.label ??
		`${asked.action}${asked.target === undefined ? "" : ` ${asked.target}`}`;
	return logged(browser.audit, asked, (doing) => {
		const go = () =>
			run({
				...doing,
				on: (tab) => {
					doing.about(tab);
					browser.touch(tab, asked.agentId);
				},
			});
		if (asked.person === "refused") return control.act(label, go);
		if (asked.person === "waits") return control.held(label, go);
		const off = asked.free === true ? undefined : control.offReason();
		if (off !== undefined) throw new NotTheAgentsTurn(off);
		return go();
	});
}

/** `run`, and one line of what came of it: also for an Agent with no browser to act on. */
export async function logged<T>(
	audit: AuditLog,
	asked: Named,
	run: (doing: Omit<Doing, "on">) => Promise<T>,
): Promise<T> {
	let on: { readonly tab: BrowserTab; readonly url: string } | undefined;
	let kept = true;
	let said: string | undefined;
	let unheeded = false;
	const record = (outcome: AuditEntry["outcome"], detail?: string): void => {
		audit.record({
			by: { kind: "agent", agentId: asked.agentId },
			road: asked.road,
			// Where the page is now; where it was, once it is gone.
			...(on === undefined
				? {}
				: { tab: on.tab.id, url: pageOf(on.tab).url || on.url }),
			kept,
			action: asked.action,
			...(asked.target === undefined ? {} : { target: asked.target }),
			...(asked.textLength === undefined
				? {}
				: { textLength: asked.textLength }),
			...(detail === undefined ? {} : { detail }),
			outcome,
		});
	};
	let answer: T;
	try {
		answer = await run({
			about: (tab, detail) => {
				on = { tab, url: pageOf(tab).url };
				if (!keeps(tab.container)) kept = false;
				said = detail;
			},
			unkept: () => {
				kept = false;
			},
			unheeded: (why) => {
				unheeded = true;
				said = why;
			},
		});
	} catch (failure: unknown) {
		record(
			failure instanceof NotAllowed ? "refused" : "failed",
			failureText(failure),
		);
		throw failure;
	}
	if (unheeded) record("refused", said);
	else if (asked.quiet !== true) record("ok", said);
	return answer;
}

/**
 * The Agent's own JavaScript or CDP command, about to go to `tab`'s page:
 * refused on a page DevHub filled a secret into, and what it does to the
 * document remembered (`documentGuard.ts`).
 */
export function agentCommand(
	tab: BrowserTab,
	method: string,
	params?: Readonly<Record<string, unknown>>,
	session?: string,
): void {
	tab.mux.guard.agentCommand(method, params, session);
	// Its document is counted from now: a navigation after this is heard.
	void tab.mux.watchDocuments().catch(() => undefined);
}
