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

import { agentIdWritten, type AgentId } from "../../model/ids.js";
import type { TerminalGrant } from "../../model/grants.js";
import { OWNED, pageKindWords } from "../../model/pageKinds.js";
import { Refusal } from "../../model/refusal.js";
import { ALLOW_ONCE, DENY } from "../../model/requestChoices.js";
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
	whyUnanswered,
	wordOf,
} from "../questions/questions.js";
import type { PaneOwners } from "./owners.js";
import { actorKey, type PaneCaller } from "./paneCall.js";
import type { AskRow, PaneQuestions } from "./paneQuestions.js";
import { paneLabel, paneName } from "./paneWords.js";
import type { Pane, PaneWhat } from "./ports.js";

export interface PaneRightsPorts {
	readonly owners: PaneOwners;
	agentName(agentId: string): string | undefined;
	/** Whether Agent `agentId` is `caller`'s: one it started, or one it leads (`agentStartedBy`). */
	agentIsOf(agentId: string, caller: string): boolean;
	anomaly(message: string): void;
	readonly terminalAccess: {
		grants(pane: string): readonly TerminalGrant[];
		defaults(): readonly TerminalGrant[];
	};
	readonly questions: Pick<PaneQuestions, "ask">;
}

/**
 * What an act in a pane is, for who may do it (`mayAct`): what is done to
 * its terminal (`TerminalAct`: `"read"`, `"text"`, `"run"`), which the
 * terminal's grants decide; `"arrange"` is anything else an Agent may do in
 * a pane of its own.
 */
type PaneAct = "arrange" | TerminalAct;

/** The question before an act the asker may not do on its own (`mayAct`). */
const PERMISSION_ROWS: readonly AskRow<"once" | "pane" | "deny">[] = [
	{ word: "once", label: ALLOW_ONCE.label, english: "Allow (This Once)" },
	{
		word: "pane",
		label: "この相手にはこのペーンをいつも許可",
		english: "Allow (Leave This Pane to This Asker)",
	},
	{ word: "deny", label: DENY.label, english: "Deny", refuses: true },
];

/** What ending Agents is called in the question, by their pane and by `agent stop`. */
export function agentClosing(names: string): string {
	return `エージェント${names}を閉じる`;
}

export class PaneRights {
	readonly #ports: PaneRightsPorts;
	/** Agent ids already said to be unknown (`checkCaller`). */
	private readonly unknown = new Set<string>();

	constructor(ports: PaneRightsPorts) {
		this.#ports = ports;
	}

	/** The Agent that opened `pane`, if one did: what runs there is its own. */
	openedBy(pane: string): AgentId | undefined {
		return agentIdWritten(
			/^agent:(.*)$/su.exec(this.#ports.owners.owner(pane) ?? "")?.[1],
		);
	}

	/** Whether what runs in terminal `pane` may be another's than the person's. */
	usedByOthers(pane: string): boolean {
		return this.#ports.owners.usedByOthers(pane);
	}

	/** Something but the person's own hand runs a command in terminal `pane`, or types there. */
	markUsed(workspaceId: string, pane: string): void {
		this.#ports.owners.markUsed(workspaceId, pane);
	}

	/** An owner record as the person reads it: an Agent by its Sidebar name. */
	ownerText(owner: string | undefined): string {
		if (owner === undefined) return "マスター";
		const [kind, ...rest] = owner.split(":");
		const name = rest.join(":");
		if (kind !== "agent") return `${name} (DevHub の外)`;
		const known = this.#ports.agentName(name);
		return known === undefined
			? `DevHub が知らないエージェント (${name})`
			: `エージェント ${known}`;
	}

	/** The same, where the person is spoken to: what is theirs is あなた's. */
	private ownerWords(owner: string | undefined): string {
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
			`devhub --tell pane … か devhub --tell term … が、DevHub にないエージェント ${id} から来ました (DEVHUB_ORIGIN の名前)。エージェントとして扱うので、マスターのペーンで動く前に聞きます。`,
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
		const key = actorKey(caller.actor);
		if (key === undefined) return true;
		if (act === "arrange")
			return (
				this.#ports.owners.allows(pane.id, key) ||
				(pane.of === "agent" &&
					caller.actor.kind === "agent" &&
					this.#ports.agentIsOf(pane.page, caller.actor.agentId))
			);
		return this.verdict(key, pane, act).kind === "go";
	}

	/** Whether `agentId` is the calling Agent's own: itself, started by it, or led by it. */
	private agentIsCallers(caller: PaneCaller, agentId: string): boolean {
		return (
			caller.actor.kind === "agent" &&
			(caller.actor.agentId === agentId ||
				this.#ports.agentIsOf(agentId, caller.actor.agentId))
		);
	}

	/** What closing `pane` does, as the question before it says. */
	closing(pane: Pane): string {
		if (pane.of === "agent")
			return agentClosing(`「${this.agentWords(pane.page)}」`);
		return OWNED[pane.of]
			? `ペーンを閉じる (${joined(pane.program?.command ?? pageKindWords(pane.of), "が終わる")})`
			: "ペーンを閉じる";
	}

	/**
	 * Before something is done to Agents in the person's place (`agent stop`,
	 * `agent manage`, ...): go on when every one is the caller's own, else ask
	 * the person once; throws on no. `ends`: what closing its pane does, so by
	 * that pane's rule (`mayAct`), a pane let to the caller included. `pane`:
	 * where one is shown; none for one shown nowhere.
	 */
	async permitOverAgents(
		caller: PaneCaller,
		agents: readonly {
			readonly workspace: NamedWorkspace;
			readonly agentId: string;
			readonly pane: Pane | undefined;
		}[],
		what: (names: string) => string,
		how: "ends" | "over",
	): Promise<void> {
		const key = actorKey(caller.actor);
		if (key === undefined) return;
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
		if (how === "ends" && agents.length === 1 && first.pane !== undefined)
			return this.permit(caller, first.workspace, first.pane, asked);
		await this.consent(caller, first.workspace, {
			pane: "",
			what: asked,
			where: "エージェント",
			rows: PERMISSION_ROWS.filter((row) => row.word !== "pane"),
		});
	}

	private agentWords(agentId: string): string {
		return this.#ports.agentName(agentId) ?? agentId;
	}

	/** The terminal's grants' answer for `act` by `key` in `pane`. */
	private verdict(key: string, pane: Pane, act: TerminalAct) {
		return terminalVerdict(this.#ports.terminalAccess.grants(pane.id), act, {
			reach: this.#ports.owners.allows(pane.id, key),
			let: this.#ports.owners.granted(pane.id, key),
		});
	}

	/**
	 * An act on a terminal that lacks the grant for it: refused at once,
	 * nobody asked — no answer and no pane let to the caller lets it.
	 */
	refuseUngranted(caller: PaneCaller, pane: Pane, act: PaneAct): void {
		const key = actorKey(caller.actor);
		if (act === "arrange" || key === undefined) return;
		const verdict = this.verdict(key, pane, act);
		if (verdict.kind === "refuse")
			throw new Refusal(
				terminalGrantRefusal(pane.id, paneLabel(pane), verdict.needs),
			);
	}

	/** Go on when the caller may; else ask the person; throws on no. */
	async permit(
		caller: PaneCaller,
		workspace: NamedWorkspace,
		pane: Pane,
		what: string,
		act: PaneAct = "arrange",
	): Promise<void> {
		this.refuseUngranted(caller, pane, act);
		if (this.mayAct(caller, pane, act)) return;
		const key = actorKey(caller.actor)!;
		const answer = await this.consent(caller, workspace, {
			pane: pane.id,
			what,
			// The pane by what its tab calls it, the id only on the CLI's line.
			where: `${paneName(pane)} (${pane.program?.command ?? pageKindWords(pane.of)}、${this.ownerWords(this.#ports.owners.owner(pane.id))}のもの)`,
		});
		// The grant taken away while the question waited: the answer is too late.
		this.refuseUngranted(caller, pane, act);
		if (answer === "pane") this.#ports.owners.grant(workspace.id, pane.id, key);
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
			pane: "",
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
		pane: string,
	): void {
		const key = actorKey(caller.actor);
		if (key === undefined) return;
		this.#ports.owners.grant(workspace.id, pane, key);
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
			readonly pane: string;
			readonly what: string;
			readonly where: string;
			/** `PERMISSION_ROWS`, but where there is no pane to let. */
			readonly rows?: typeof PERMISSION_ROWS;
		},
	): Promise<"once" | "pane"> {
		const key = actorKey(caller.actor)!;
		const who = this.ownerText(key);
		const answer = await this.#ports.questions.ask(caller, {
			who,
			workspaceId: workspace.id,
			...(ask.pane === "" ? {} : { about: ask.pane }),
			what: ask.what,
			title: `${who} の操作の確認`,
			// The heading is one line, so what is asked leads; where, on the
			// line under it.
			question: `${who}: ${ask.what}\n${workspace.name} の${ask.where}`,
			rows: ask.rows ?? PERMISSION_ROWS,
		});
		const word = wordOf(answer);
		if (word === "once" || word === "pane") return word;
		const act = `${ask.what}${ask.pane === "" ? "" : ` (${ask.pane})`}`;
		throw new Refusal(
			answer.kind === "unanswered"
				? `${whyUnanswered(answer)}ので、何もしていません (${act})。マスターが断ったのではありません。会話の中でマスターに、これをしてよいか聞き、答えてもらえるときにもう一度実行してください。`
				: `マスターは許しませんでした (${act})。繰り返し聞かず、会話の中でマスターに聞いてください。`,
		);
	}

	/** Who asks a question, as its heading says: the person, or the Agent by name. */
	asker(caller: PaneCaller): PersonQuestion["who"] {
		return caller.actor.kind === "person"
			? THE_PERSON
			: this.ownerText(actorKey(caller.actor)!);
	}
}

/**
 * Whether what a new pane runs was put to the person (`consentToRun`): then
 * it is made as they allowed it, not read again from its pane of origin.
 */
export function consented(caller: PaneCaller, what: PaneWhat): boolean {
	return (
		actorKey(caller.actor) !== undefined &&
		what.kind === "new" &&
		(what.terminal?.command.length ?? 0) > 0
	);
}
