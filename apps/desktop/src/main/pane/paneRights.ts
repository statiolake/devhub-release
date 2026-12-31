/**
 * Whose a pane is (`owners.ts`), and who may do what in it
 * (`docs/terminal-permission.md`). It guards against a mistake, not an adversary.
 */

import { DEVHUB_VARIABLES } from "../cli/devhubLine.js";
import type { GrantStore } from "../../model/grantStore.js";
import type {
	AgentId,
	PageId,
	PaneId,
	PtyId,
	WorkspaceId,
} from "../../model/ids.js";
import type { TerminalGrant } from "../../model/grants.js";
import { isPageOf, PAGE_KIND } from "../../model/page.js";
import { Refusal } from "../../model/refusal.js";
import { ALLOW_ONCE, ALLOW_IN_PANE } from "../../model/requestChoices.js";
import { joined } from "../../model/japaneseSpacing.js";
import {
	newTerminalRefusal,
	newTerminalVerdict,
	type TerminalAct,
	terminalGrantRefusal,
	terminalVerdict,
} from "../../model/terminalAccess.js";
import type { NamedWorkspace } from "../../model/workspaceNames.js";
import {
	type Asker,
	THE_PERSON,
	notLet,
	wordOf,
	DENY_ROW,
} from "../questions/questions.js";
import { type Owner, ownerOf, type PaneOwners } from "./owners.js";
import { personHand, type PaneCaller } from "./paneCall.js";
import type { AskRow, PaneQuestions } from "./paneQuestions.js";
import { paneLabel, paneName, pageWord } from "./paneWords.js";
import type { NewTerminal, Pane, PaneWhat } from "./ports.js";
import type { AppModel } from "../../model/appModel.js";

export interface PaneRightsPorts {
	readonly owners: PaneOwners;
	agentName(agentId: AgentId): string | undefined;
	readonly agentIsOf: AppModel["agentIsOf"];
	anomaly(message: string): void;
	readonly terminalAccess: Pick<
		GrantStore<TerminalGrant, PtyId>,
		"grants" | "defaults"
	>;
	readonly questions: Pick<PaneQuestions, "ask">;
}

/**
 * What an act in a pane is: what is done to its terminal, which that terminal's
 * grants decide, or `"arrange"`, anything else.
 */
export type PaneAct = "arrange" | TerminalAct;

/** Before an act the asker may not do on its own (`mayAct`). */
const PERMISSION_ROWS: readonly AskRow<"once" | "pane" | "deny">[] = [
	{ word: "once", label: ALLOW_ONCE.label, english: "Allow (This Once)" },
	{
		word: "pane",
		label: ALLOW_IN_PANE.label,
		english: "Allow (Leave This Pane to This Asker)",
	},
	{ ...DENY_ROW, english: "Deny" },
];

export function agentClosing(names: string): string {
	return `エージェント${names}を閉じる`;
}

const agentShown = ({ page }: Pane): AgentId | undefined =>
	isPageOf(page, "agent") ? page.content.agentId : undefined;

/** By the program in it, else by its kind. */
const paneRuns = (pane: Pane): string =>
	pane.program?.command ?? pageWord(pane);

/**
 * `ends`: as closing its pane does, so a pane let to the caller will do;
 * `over`: taken over, steered, or spoken for.
 */
export type DoneToAgents = "ends" | "over";

/** `pane` undefined: it is shown nowhere. */
export interface ActedOnAgent {
	readonly workspace: NamedWorkspace;
	readonly agentId: AgentId;
	readonly pane: Pane | undefined;
}

export class PaneRights {
	readonly #ports: PaneRightsPorts;
	/** Said to be unknown already (`checkCaller`). */
	private readonly unknown = new Set<AgentId>();

	constructor(ports: PaneRightsPorts) {
		this.#ports = ports;
	}

	/** What runs there is its own. */
	openedBy(pageId: PageId): AgentId | undefined {
		const owner = this.#ports.owners.owner(pageId);
		return owner?.kind === "agent" ? owner.agentId : undefined;
	}

	usedByOthers(pageId: PageId): boolean {
		return this.#ports.owners.usedByOthers(pageId);
	}

	markUsed(workspaceId: WorkspaceId, pageId: PageId): void {
		this.#ports.owners.markUsed(workspaceId, pageId);
	}

	/**
	 * One started with a command by anything but the person's own hand is
	 * another's use; a shell somebody else opened runs what the person types in
	 * it. `caller` absent: DevHub, for a program that asked it to.
	 */
	startedWith(
		workspaceId: WorkspaceId,
		pageId: PageId,
		command: readonly string[],
		caller?: PaneCaller,
	): void {
		if (command.length > 0 && (caller === undefined || !personHand(caller)))
			this.markUsed(workspaceId, pageId);
	}

	/** As the person reads it: an Agent by its Sidebar name. */
	ownerText(owner: Owner | undefined): string {
		if (owner === undefined) return "マスター";
		if (owner.kind !== "agent") return `${owner.label} (DevHub の外)`;
		const known = this.#ports.agentName(owner.agentId);
		return known === undefined
			? `DevHub が知らないエージェント (${owner.agentId})`
			: `エージェント ${known}`;
	}

	/** Where the person is spoken to: what is theirs is あなた's. */
	private ownerWords(owner: Owner | undefined): string {
		return owner === undefined ? "あなた" : this.ownerText(owner);
	}

	/**
	 * A stale or made-up DEVHUB_ORIGIN: it stays guarded as an Agent, and is said
	 * once.
	 */
	checkCaller(caller: PaneCaller): void {
		if (caller.actor.kind !== "agent") return;
		const id = caller.actor.agentId;
		if (this.#ports.agentName(id) !== undefined || this.unknown.has(id)) return;
		this.unknown.add(id);
		this.#ports.anomaly(
			`devhub --tell pane … か devhub --tell term … が、DevHub にないエージェント ${id} から来ました (${DEVHUB_VARIABLES.origin} の名前)。エージェントとして扱うので、マスターのペーンで動く前に聞きます。`,
		);
	}

	/**
	 * Whether the caller may do `act` in `pane` without asking. An Agent's pane
	 * is its own when the Agent is (`agentIsOf`).
	 */
	mayAct(caller: PaneCaller, pane: Pane, act: PaneAct = "arrange"): boolean {
		const who = ownerOf(caller.actor);
		if (who === undefined) return true;
		if (act === "arrange") {
			const agentId = agentShown(pane);
			return (
				this.#ports.owners.allows(pane.page.id, who) ||
				(agentId !== undefined &&
					caller.actor.kind === "agent" &&
					this.#ports.agentIsOf(agentId, caller.actor.agentId))
			);
		}
		return this.verdict(who, pane, act).kind === "go";
	}

	/** Itself, started by it, or led by it. */
	private agentIsCallers(caller: PaneCaller, agentId: AgentId): boolean {
		return (
			caller.actor.kind === "agent" &&
			(caller.actor.agentId === agentId ||
				this.#ports.agentIsOf(agentId, caller.actor.agentId))
		);
	}

	/** As the question before it says. */
	closing(pane: Pane): string {
		const agentId = agentShown(pane);
		if (agentId !== undefined)
			return agentClosing(`「${this.agentWords(agentId)}」`);
		return PAGE_KIND[pane.page.content.kind].livesIn === "pane"
			? `ペーンを閉じる (${joined(paneRuns(pane), "が終わる")})`
			: "ペーンを閉じる";
	}

	/**
	 * Before something is done to Agents in the person's place: go on when every
	 * one is the caller's own, else ask the person once; throws on no.
	 */
	async permitOverAgents(
		caller: PaneCaller,
		agents: readonly ActedOnAgent[],
		what: (names: string) => string,
		how: DoneToAgents,
	): Promise<void> {
		const who = ownerOf(caller.actor);
		if (who === undefined) return;
		const others = agents.filter(({ agentId, pane }) =>
			how === "ends" && pane !== undefined
				? !this.mayAct(caller, pane)
				: !this.agentIsCallers(caller, agentId),
		);
		const first = others[0];
		if (first === undefined) return;
		const asked = what(
			others.map(({ agentId }) => `「${this.agentWords(agentId)}」`).join(""),
		);
		if (how === "ends" && agents.length === 1 && first.pane !== undefined) {
			await this.permit(caller, first.workspace, first.pane, asked);
			return;
		}
		await this.consent(caller, first.workspace, {
			paneId: undefined,
			what: asked,
			where: "エージェント",
			rows: PERMISSION_ROWS.filter((row) => row.word !== "pane"),
		});
	}

	private agentWords(agentId: AgentId): string {
		return this.#ports.agentName(agentId) ?? agentId;
	}

	private verdict(who: Owner, pane: Pane, act: TerminalAct) {
		return terminalVerdict(
			isPageOf(pane.page, "terminal")
				? this.#ports.terminalAccess.grants(pane.page.content.ptyId)
				: this.#ports.terminalAccess.defaults(),
			act,
			{
				reach: this.#ports.owners.allows(pane.page.id, who),
				let: this.#ports.owners.granted(pane.page.id, who),
			},
		);
	}

	/**
	 * Refused at once, nobody asked: no answer and no pane let to the caller lets
	 * it.
	 */
	refuseUngranted(caller: PaneCaller, pane: Pane, act: PaneAct): void {
		const who = ownerOf(caller.actor);
		if (act === "arrange" || who === undefined) return;
		const verdict = this.verdict(who, pane, act);
		if (verdict.kind === "refuse")
			throw new Refusal(
				terminalGrantRefusal(pane.id, paneLabel(pane), verdict.needs),
			);
	}

	/**
	 * Go on when the caller may; else ask the person; throws on no. True: the
	 * person was asked, so what acts on what runs there looks again
	 * (`PanesNow.asAsked`).
	 */
	async permit(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		pane: Pane,
		what: string,
		act: PaneAct = "arrange",
	): Promise<boolean> {
		this.refuseUngranted(caller, pane, act);
		if (this.mayAct(caller, pane, act)) return false;
		const who = ownerOf(caller.actor)!;
		const answer = await this.consent(caller, workspace, {
			paneId: pane.id,
			what,
			// The pane by what its tab calls it, the id only on the CLI's line.
			where: `${paneName(pane)} (${paneRuns(pane)}、${this.ownerWords(this.#ports.owners.owner(pane.page.id))}のもの)`,
		});
		// The grant taken away while the question waited: the answer is too late.
		this.refuseUngranted(caller, pane, act);
		if (answer === "pane")
			this.#ports.owners.grant(workspace.id, pane.page.id, who);
		return true;
	}

	/**
	 * What is done to a tab as one: the person is asked once, at the first of
	 * `panes` the caller may not act on alone.
	 */
	async permitTab(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		panes: readonly Pane[],
		what: string,
	): Promise<void> {
		const others = panes.find((pane) => !this.mayAct(caller, pane));
		if (others !== undefined)
			await this.permit(caller, workspace, others, what);
	}

	/**
	 * A new terminal given a command runs it at once, so it is asked for as
	 * Return is, before anything is made, by the grants it would start with.
	 * True: the caller may have the pane once made (`grantOpened`). Throws on no.
	 */
	async consentToRun(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		what: PaneWhat,
		where: string,
	): Promise<boolean> {
		const terminal = terminalOf(what);
		if (terminal === undefined || !consented(caller, what)) return false;
		if (this.newTerminalGoes()) return false;
		const { command, cwd } = terminal;
		const answer = await this.consent(caller, workspace, {
			paneId: undefined,
			what: `コマンドを実行する: ${command.join(" ")}`,
			where: `${where} (${cwd ?? "既定のフォルダ"})`,
		});
		// The default changed while the question waited: the answer is too late.
		this.newTerminalGoes();
		return answer === "pane";
	}

	/**
	 * Without the question; throws where the grants it would start with refuse
	 * it.
	 */
	private newTerminalGoes(): boolean {
		const verdict = newTerminalVerdict(this.#ports.terminalAccess.defaults());
		if (verdict.kind === "refuse") throw new Refusal(newTerminalRefusal());
		return verdict.kind === "go";
	}

	grantOpened(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		pageId: PageId,
	): void {
		const who = ownerOf(caller.actor);
		if (who === undefined) return;
		this.#ports.owners.grant(workspace.id, pageId, who);
	}

	/**
	 * The one question before an act the caller may not do on its own. What it
	 * throws tells the person's no from nobody's answer.
	 */
	private async consent(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		ask: {
			readonly paneId: PaneId | undefined;
			readonly what: string;
			readonly where: string;
			/** `PERMISSION_ROWS`; fewer where there is no pane to let. */
			readonly rows?: typeof PERMISSION_ROWS;
		},
	): Promise<"once" | "pane"> {
		const who = this.ownerText(ownerOf(caller.actor));
		const answer = await this.#ports.questions.ask(caller, {
			who: { kind: "named", name: who },
			workspaceId: workspace.id,
			...(ask.paneId === undefined
				? {}
				: { about: { kind: "panes", ids: [ask.paneId] } }),
			what: ask.what,
			title: `${who} の操作の確認`,
			// The heading is one line, so what is asked leads; where, on the
			// line under it.
			question: `${who}: ${ask.what}\n${workspace.name} の${ask.where}`,
			rows: ask.rows ?? PERMISSION_ROWS,
		});
		const word = wordOf(answer);
		if (word === "once" || word === "pane") return word;
		const act = `${ask.what}${ask.paneId === undefined ? "" : ` (${ask.paneId})`}`;
		throw new Refusal(notLet(answer, act));
	}

	/** As a question's heading says. */
	asker(caller: PaneCaller): Asker {
		return caller.actor.kind === "person"
			? THE_PERSON
			: { kind: "named", name: this.ownerText(ownerOf(caller.actor)!) };
	}
}

const terminalOf = (what: PaneWhat): NewTerminal | undefined =>
	what.kind === "new" && what.start.kind === "terminal"
		? what.start.terminal
		: undefined;

/** None: the shell, or a pane that is no new terminal. */
export const commandOf = (what: PaneWhat): readonly string[] =>
	terminalOf(what)?.command ?? [];

/**
 * Whether what a new pane runs was put to the person (`consentToRun`): then it
 * is made as they allowed it, not read again from its pane of origin.
 */
export function consented(caller: PaneCaller, what: PaneWhat): boolean {
	return ownerOf(caller.actor) !== undefined && commandOf(what).length > 0;
}
