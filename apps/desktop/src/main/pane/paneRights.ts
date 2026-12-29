/**
 * Whose a pane is (`owners.ts`), and who may do what in it.
 *
 * Who may do what. The person may do anything. An Agent, or a program
 * DevHub did not start, may do anything to a pane it opened (its own) or
 * one the person let it have (`pane share`, or "this pane" to a question);
 * in the person's other panes it may look (`term capture`, `term wait`),
 * type text that is only text, and press keys that only edit or move
 * (characters, arrows, Backspace, Tab, Esc), as far as that terminal's
 * grants let it (`model/terminalAccess.ts`: 画面を読む, 文字を打つ,
 * 確かめずに実行する). What would run, stop or take something there —
 * Return or another control key, a signal, closing, moving or sizing the
 * pane — is asked of the person (`questions/questions.ts`), in the window
 * and through `pane answer`; without an answer within `ASK_TIMEOUT_MS`
 * nothing is done, and the caller is told that nobody answered.
 *
 * It guards against a mistake, not an adversary: the processes the
 * Agents run can still reach the terminal by other means until a later
 * step takes those away.
 */

import { DEVHUB_VARIABLES } from "../cli/devhubLine.js";
import type { GrantStore } from "../../model/grantStore.js";
import type { PageId } from "../../model/pageId.js";
import { type AgentId, type WorkspaceId } from "../../model/ids.js";
import type { TerminalGrant } from "../../model/grants.js";
import { OWNED, pageKindWords, agentOnPage } from "../../model/pageKinds.js";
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
	type PersonQuestion,
	THE_PERSON,
	notLet,
	wordOf,
	DENY_ROW,
} from "../questions/questions.js";
import { type Owner, ownerOf, type PaneOwners } from "./owners.js";
import { personHand, type PaneCaller } from "./paneCall.js";
import type { AskRow, PaneQuestions } from "./paneQuestions.js";
import { paneLabel, paneName } from "./paneWords.js";
import type { Pane, PaneWhat } from "./ports.js";
import type { AppModel } from "../../model/appModel.js";

export interface PaneRightsPorts {
	readonly owners: PaneOwners;
	agentName(agentId: AgentId): string | undefined;
	/** Whether Agent `agentId` is `caller`'s: one it started, or one it leads (`agentStartedBy`). */
	readonly agentIsOf: AppModel["agentIsOf"];
	anomaly(message: string): void;
	readonly terminalAccess: Pick<
		GrantStore<TerminalGrant, PageId>,
		"grants" | "defaults"
	>;
	readonly questions: Pick<PaneQuestions, "ask">;
}

/**
 * What an act in a pane is, for who may do it (`mayAct`): what is done to
 * its terminal (`TerminalAct`: `"read"`, `"text"`, `"run"`), which the
 * terminal's grants decide; `"arrange"` is anything else an Agent may do in
 * a pane of its own.
 */
export type PaneAct = "arrange" | TerminalAct;

/** The question before an act the asker may not do on its own (`mayAct`). */
const PERMISSION_ROWS: readonly AskRow<"once" | "pane" | "deny">[] = [
	{ word: "once", label: ALLOW_ONCE.label, english: "Allow (This Once)" },
	{
		word: "pane",
		label: ALLOW_IN_PANE.label,
		english: "Allow (Leave This Pane to This Asker)",
	},
	{ ...DENY_ROW, english: "Deny" },
];

/** What ending Agents is called in the question, by their pane and by `agent stop`. */
export function agentClosing(names: string): string {
	return `エージェント${names}を閉じる`;
}

/** What a pane shows, by the program in it, else by its kind. */
const paneRuns = (pane: Pane): string =>
	pane.program?.command ?? pageKindWords(pane.of);

/** What is done to others' Agents: `ends` as closing its pane does, so a pane let to the caller will do; `over` them. */
export type DoneToAgents = "ends" | "over";

/** An Agent a command acts on, and the pane it is shown in: none for one shown nowhere. */
export interface ActedOnAgent {
	readonly workspace: NamedWorkspace;
	readonly agentId: AgentId;
	readonly pane: Pane | undefined;
}

export class PaneRights {
	readonly #ports: PaneRightsPorts;
	/** Agent ids already said to be unknown (`checkCaller`). */
	private readonly unknown = new Set<AgentId>();

	constructor(ports: PaneRightsPorts) {
		this.#ports = ports;
	}

	/** The Agent that opened `pane`, if one did: what runs there is its own. */
	openedBy(pane: PageId): AgentId | undefined {
		const owner = this.#ports.owners.owner(pane);
		return owner?.kind === "agent" ? owner.agentId : undefined;
	}

	/** Whether what runs in terminal `pane` may be another's than the person's. */
	usedByOthers(pane: PageId): boolean {
		return this.#ports.owners.usedByOthers(pane);
	}

	/** Something but the person's own hand runs a command in terminal `pane`, or types there. */
	markUsed(workspaceId: WorkspaceId, pane: PageId): void {
		this.#ports.owners.markUsed(workspaceId, pane);
	}

	/**
	 * Terminal `pane` was started on `command`: one started with a command by
	 * anything but the person's own hand is another's use. A shell somebody
	 * else opened runs what the person types in it. `caller`: who asked;
	 * absent, DevHub, for a program that asked it to.
	 */
	startedWith(
		workspaceId: WorkspaceId,
		pane: PageId,
		command: readonly string[],
		caller?: PaneCaller,
	): void {
		if (command.length > 0 && (caller === undefined || !personHand(caller)))
			this.markUsed(workspaceId, pane);
	}

	/** An owner record as the person reads it: an Agent by its Sidebar name. */
	ownerText(owner: Owner | undefined): string {
		if (owner === undefined) return "マスター";
		if (owner.kind !== "agent") return `${owner.label} (DevHub の外)`;
		const known = this.#ports.agentName(owner.agentId);
		return known === undefined
			? `DevHub が知らないエージェント (${owner.agentId})`
			: `エージェント ${known}`;
	}

	/** The same, where the person is spoken to: what is theirs is あなた's. */
	private ownerWords(owner: Owner | undefined): string {
		return owner === undefined ? "あなた" : this.ownerText(owner);
	}

	/**
	 * An Agent's request names an Agent DevHub does not have (a stale or
	 * made-up DEVHUB_ORIGIN): it stays guarded as an Agent, and is said once.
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
	 * Whether the caller may do `act` in `pane` without asking. The person
	 * may do anything. Anyone else may arrange, stop or close what is its
	 * own or was let to it; an Agent's pane is its own when the Agent is
	 * (`agentIsOf`). What it may do to a terminal is that terminal's
	 * grants (`terminalVerdict`, `model/terminalAccess.ts`), the one rule:
	 * reading with 画面を読む, or in a pane within its reach; writing with
	 * 文字を打つ only; what runs something with 確かめずに実行する or in a
	 * pane the person let it have (`pane share`, "this pane" to the
	 * question), its own pane included — else the person is asked.
	 */
	mayAct(caller: PaneCaller, pane: Pane, act: PaneAct = "arrange"): boolean {
		const who = ownerOf(caller.actor);
		if (who === undefined) return true;
		if (act === "arrange") {
			const agentId = agentOnPage(pane);
			return (
				this.#ports.owners.allows(pane.id, who) ||
				(agentId !== undefined &&
					caller.actor.kind === "agent" &&
					this.#ports.agentIsOf(agentId, caller.actor.agentId))
			);
		}
		return this.verdict(who, pane, act).kind === "go";
	}

	/** Whether `agentId` is the calling Agent's own: itself, started by it, or led by it. */
	private agentIsCallers(caller: PaneCaller, agentId: AgentId): boolean {
		return (
			caller.actor.kind === "agent" &&
			(caller.actor.agentId === agentId ||
				this.#ports.agentIsOf(agentId, caller.actor.agentId))
		);
	}

	/** What closing `pane` does, as the question before it says. */
	closing(pane: Pane): string {
		const agentId = agentOnPage(pane);
		if (agentId !== undefined)
			return agentClosing(`「${this.agentWords(agentId)}」`);
		return OWNED[pane.of]
			? `ペーンを閉じる (${joined(paneRuns(pane), "が終わる")})`
			: "ペーンを閉じる";
	}

	/**
	 * Before something is done to Agents in the person's place (`agent stop`,
	 * `agent manage`, ...): go on when every one is the caller's own, else ask
	 * the person once; throws on no. `ends`: what closing its pane does, so by
	 * that pane's rule (`mayAct`), a pane let to the caller included.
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
			pane: undefined,
			what: asked,
			where: "エージェント",
			rows: PERMISSION_ROWS.filter((row) => row.word !== "pane"),
		});
	}

	private agentWords(agentId: AgentId): string {
		return this.#ports.agentName(agentId) ?? agentId;
	}

	/** The terminal's grants' answer for `act` by `who` in `pane`. */
	private verdict(who: Owner, pane: Pane, act: TerminalAct) {
		return terminalVerdict(this.#ports.terminalAccess.grants(pane.id), act, {
			reach: this.#ports.owners.allows(pane.id, who),
			let: this.#ports.owners.granted(pane.id, who),
		});
	}

	/**
	 * An act on a terminal that lacks the grant for it: refused at once,
	 * nobody asked — no answer and no pane let to the caller lets it.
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
	 * Go on when the caller may; else ask the person; throws on no. Whether
	 * the person was asked: then the pane is as it was before they thought
	 * about it, and what acts on what runs there looks again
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
			pane: pane.id,
			what,
			// The pane by what its tab calls it, the id only on the CLI's line.
			where: `${paneName(pane)} (${paneRuns(pane)}、${this.ownerWords(this.#ports.owners.owner(pane.id))}のもの)`,
		});
		// The grant taken away while the question waited: the answer is too late.
		this.refuseUngranted(caller, pane, act);
		if (answer === "pane") this.#ports.owners.grant(workspace.id, pane.id, who);
		return true;
	}

	/**
	 * Go on with what is done to a tab as one: the person is asked once, at
	 * the first of `panes` the caller may not act on alone.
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
	 * A new terminal given a command runs it at once, so it is asked for
	 * as Return is (`mayAct`'s "run"), by the grants it would start with
	 * (`newTerminalVerdict`): the person's word before anything is made, or
	 * none needed when the person asked for it themselves, it starts only a
	 * shell, or new terminals start with 確かめずに実行する; refused when
	 * they start without 文字を打つ. "This pane" lets the caller have the
	 * pane once made (`grantOpened`). Throws on no.
	 */
	async consentToRun(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		what: PaneWhat,
		where: string,
	): Promise<boolean> {
		if (!consented(caller, what) || what.kind !== "new") return false;
		if (this.newTerminalGoes()) return false;
		const { command, cwd } = what.terminal!;
		const answer = await this.consent(caller, workspace, {
			pane: undefined,
			what: `コマンドを実行する: ${command.join(" ")}`,
			where: `${where} (${cwd ?? "既定のフォルダ"})`,
		});
		// The default changed while the question waited: the answer is too late.
		this.newTerminalGoes();
		return answer === "pane";
	}

	/**
	 * Whether a new terminal's command runs without the question, by the
	 * grants it would start with; throws where they refuse it.
	 */
	private newTerminalGoes(): boolean {
		const verdict = newTerminalVerdict(this.#ports.terminalAccess.defaults());
		if (verdict.kind === "refuse") throw new Refusal(newTerminalRefusal());
		return verdict.kind === "go";
	}

	/** A new pane the person let the caller have (`consentToRun`'s "this pane"). */
	grantOpened(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		pane: PageId,
	): void {
		const who = ownerOf(caller.actor);
		if (who === undefined) return;
		this.#ports.owners.grant(workspace.id, pane, who);
	}

	/**
	 * The one question before an act the caller may not do on its own
	 * (`PERMISSION_ROWS`): "once" or "pane"; anything else throws, and what
	 * it says tells the person's no from nobody's answer.
	 */
	private async consent(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		ask: {
			readonly pane: PageId | undefined;
			readonly what: string;
			readonly where: string;
			/** `PERMISSION_ROWS`, but where there is no pane to let. */
			readonly rows?: typeof PERMISSION_ROWS;
		},
	): Promise<"once" | "pane"> {
		const who = this.ownerText(ownerOf(caller.actor));
		const answer = await this.#ports.questions.ask(caller, {
			who,
			workspaceId: workspace.id,
			...(ask.pane === undefined ? {} : { about: [ask.pane] }),
			what: ask.what,
			title: `${who} の操作の確認`,
			// The heading is one line, so what is asked leads; where, on the
			// line under it.
			question: `${who}: ${ask.what}\n${workspace.name} の${ask.where}`,
			rows: ask.rows ?? PERMISSION_ROWS,
		});
		const word = wordOf(answer);
		if (word === "once" || word === "pane") return word;
		const act = `${ask.what}${ask.pane === undefined ? "" : ` (${ask.pane})`}`;
		throw new Refusal(notLet(answer, act));
	}

	/** Who asks a question, as its heading says: the person, or the Agent by name. */
	asker(caller: PaneCaller): PersonQuestion["who"] {
		return caller.actor.kind === "person"
			? THE_PERSON
			: this.ownerText(ownerOf(caller.actor)!);
	}
}

/**
 * Whether what a new pane runs was put to the person (`consentToRun`): then
 * it is made as they allowed it, not read again from its pane of origin.
 */
export function consented(caller: PaneCaller, what: PaneWhat): boolean {
	return (
		ownerOf(caller.actor) !== undefined &&
		what.kind === "new" &&
		(what.terminal?.command.length ?? 0) > 0
	);
}
