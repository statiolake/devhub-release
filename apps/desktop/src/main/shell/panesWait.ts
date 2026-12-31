import { askerText } from "../questions/questions.js";
/**
 * The waits of a command for the person's answer on the trust sheet
 * (`docs/devhub-cli.md`, "While the person is asked"). There are two, and
 * Ctrl-C is another thing in each: before anything is made (`PanesWait`), and
 * for the start of the Agent the command itself has made (`sayStartWaits`).
 */

import { trustAwaited } from "./trustSheet.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { AppModel } from "../../model/appModel.js";
import { Refusal } from "../../model/refusal.js";
import { TRUST_HEADING } from "../../model/trust.js";
import type { AskingCommand } from "../cli/controlServer.js";
import type { TreeLayout } from "../pane/treeLayout.js";
import type { Questions, StandingQuestion } from "../questions/questions.js";

export interface PanesWaitPorts {
	readonly model: () => AppModel;
	readonly layout: () => Pick<TreeLayout, "busy" | "settled">;
	readonly questions: Pick<Questions, "onChanged" | "standing">;
	readonly quit: () => AbortSignal;
}

const ANSWERED_THERE = `DevHub のウインドウに出ている「${TRUST_HEADING}」で答えると進みます。`;

/**
 * `held` is told once, as soon as Agent `agentId`'s start waits for the person,
 * until `started` settles. The Agent is there already, so nothing of the start
 * is taken back when the command goes.
 */
export function sayStartWaits(
	questions: PanesWaitPorts["questions"],
	agentId: AgentId,
	started: Promise<unknown>,
	held: (why: string) => void,
): void {
	let over = (): void => undefined;
	const say = () => {
		const question = trustAwaited(questions, agentId);
		if (question === undefined) return;
		over();
		held(
			`エージェント ${askerText(question.who)} (${agentId}) は作ってありますが、起動する前に、${question.what}の答えを待っています。${ANSWERED_THERE}信頼しなければ起動しません。Ctrl-C は待つのをやめるだけです。エージェントも質問も残り、信頼されれば起動します。`,
		);
	};
	over = questions.onChanged(say);
	started.then(over, over);
	say();
}

/** `act` is what the command does, as a verb (`X を開く`). */
export class PanesWait {
	readonly #ports: PanesWaitPorts;
	readonly #act: string;
	readonly #asker: AskingCommand | undefined;
	readonly #waitedFor = new Set<WorkspaceId>();

	constructor(
		ports: PanesWaitPorts,
		act: string,
		asker: AskingCommand | undefined,
	) {
		this.#ports = ports;
		this.#act = act;
		this.#asker = asker;
	}

	waitedFor(workspaceId: WorkspaceId): boolean {
		return this.#waitedFor.has(workspaceId);
	}

	/** Settled once the tree of `workspaceId` takes the command at once. */
	async free(workspaceId: WorkspaceId): Promise<void> {
		const layout = this.#ports.layout();
		const say = () => {
			if (this.#waitedFor.has(workspaceId)) return;
			const question = this.#asked(workspaceId);
			if (question === undefined) return;
			this.#waitedFor.add(workspaceId);
			this.#asker?.held(
				`${this.#act}前に、${question.what}の答えを待っています (${askerText(question.who)} の起動に必要です)。${ANSWERED_THERE}Ctrl-C で取りやめると、何もしません。`,
			);
		};
		const quit = this.#ports.quit();
		const ended = [quit, this.#asker?.gone].filter((one) => one !== undefined);
		let leave = (): void => undefined;
		const left = new Promise<void>((resolve) => {
			leave = resolve;
		});
		for (const one of ended) one.addEventListener("abort", leave);
		const unheard = this.#ports.questions.onChanged(say);
		try {
			while (!ended.some((one) => one.aborted) && layout.busy(workspaceId)) {
				say();
				await Promise.race([layout.settled(workspaceId), left]);
			}
		} finally {
			unheard();
			for (const one of ended) one.removeEventListener("abort", leave);
		}
		if (quit.aborted)
			throw new Refusal(
				`DevHub が終了するため、${this.#act}のをやめました。DevHub を起動してから、もう一度実行してください。`,
			);
		if (this.#asker?.gone.aborted === true)
			throw new Refusal(`取りやめられたため、${this.#act}のをやめました。`);
	}

	#asked(workspaceId: WorkspaceId): StandingQuestion | undefined {
		const model = this.#ports.model();
		return this.#ports.questions
			.standing()
			.find(
				({ trust }) =>
					trust?.asker.kind === "agent" &&
					model.workspaceForAgent(trust.asker.agentId)?.id === workspaceId,
			);
	}
}
