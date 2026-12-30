/**
 * One act of an Agent on the browser, whichever road it came by: a verb
 * (`driver.ts`), a call of a script's (`script.ts`) or a CDP command
 * (`cdpEndpoint.ts`). It is asked, held and logged here only, so a road has
 * nothing of these to forget.
 *
 * What an act was given is not logged: a road names what its log line says of
 * it (`target`, `textLength`), never its parameters.
 */

import { keeps } from "../../model/browserContainer.js";
import { failureText } from "../../model/failure.js";
import type { AgentOnRoad, AuditEntry, AuditLog } from "./audit.js";
import { NotTheAgentsTurn } from "./control.js";
import { NotAllowed } from "./policy.js";
import { pageOf, type BrowserTab, type WorkspaceBrowser } from "./types.js";

interface Named
	extends AgentOnRoad,
		Pick<AuditEntry, "action" | "target" | "textLength"> {
	/** Part of another act or of a client's own bookkeeping: logged only when nothing came of it. */
	readonly quiet?: boolean;
}

export interface AgentAct extends Named {
	/** In the pane's words. Absent: its action and target. */
	readonly label?: string;
	/**
	 * While the person has the browser: `waits` is held until they hand it back;
	 * `goes on` only watches.
	 */
	readonly person: "refused" | "waits" | "goes on";
	/** An Agent with no grant may too: it says what it may do. */
	readonly free?: boolean;
}

export interface Doing {
	/** The Agent operates the page from here. */
	on(tab: BrowserTab): void;
	/** Its page is left alone. */
	about(tab: BrowserTab, detail?: string): void;
	/** It is, or a part of it is, on a page nothing is kept of: its line is this run's only. */
	unkept(): void;
	/** Answered as if done, because its client needs that; nothing was, for this reason. */
	unheeded(why: string): void;
}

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

/** Also for an Agent with no browser to act on. */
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
				: { tab: on.tab.number, url: pageOf(on.tab).url || on.url }),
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
 * Before the Agent's own JavaScript or CDP command goes to `tab`'s page
 * (`documentGuard.ts`).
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
