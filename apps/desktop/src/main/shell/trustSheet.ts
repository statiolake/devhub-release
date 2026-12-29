/**
 * The question whether what an Agent starts in, or the folder whose settings
 * the Editor would read, is trusted, and the sheet the person answers it on.
 *
 * Each Agent about to start puts a question of its own in the one register
 * (`askTrust`, `questions/questions.ts`), and it stands there for as long as
 * the start waits: who waits for the person's trust is read from the register
 * (`trustAwaited`) and kept nowhere else.
 *
 * All that stand are drawn on one sheet (`TrustSheet`, the picker page's
 * `trust-review`). A question put while the sheet is up joins it as more
 * rows, whatever the person has already checked kept. Agents asking the same
 * thing (one repository, the same configuration) share one row, and one
 * answer settles them all.
 *
 * The answer is the set of rows checked, each repository or folder row with
 * the scope chosen for it (the row alone, or everything under one of its
 * folders above). A row on the sheet they did not check is a no; so is every
 * one when they cancel. A row that joined as they pressed was never seen, and
 * is asked on the next sheet. A sheet that goes any other way was answered by
 * nobody, and every Agent waiting is told that. Nothing starts chosen, and one
 * thing alone is trusted by its own button, which Return is not: a person who
 * presses Return without reading has trusted nothing, and what joins while
 * their hand is on Return can never be trusted by that keypress.
 *
 * What is trusted comes in through `TrustSheet.answer` alone, row by row: the
 * question's word without rows trusts nothing.
 */

import type { Mutable } from "../../model/mutable.js";
import type { AgentId } from "../../model/ids.js";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { isDeepStrictEqual } from "node:util";
import {
	type CheckedTrust,
	TRUST_HEADING,
	type TrustAsker,
	type TrustEntry,
	type TrustItem,
	TRUST_CHOSEN,
} from "../../model/trust.js";
import type { TrustReviewWire } from "../../ipc/trust.js";
import {
	describeUnit,
	type TrustReply,
	type TrustRequest,
} from "../trust/folderTrust.js";
import {
	answeredInWindow,
	type Questions,
	type StandingQuestion,
} from "../questions/questions.js";
import type { Modals } from "./modals.js";

const ONLY_ON_THE_SHEET = answeredInWindow(
	"信頼するかどうかの質問",
	`「${TRUST_HEADING}」で、信頼するものを選んで`,
);

/** Put what `request` needs trusted to the person, and wait for what became of it. */
export async function askTrust(
	questions: Pick<Questions, "put">,
	request: TrustRequest,
): Promise<TrustReply> {
	const { asker, items } = request;
	const gone = new AbortController();
	const stop = request.gone?.onCancelled(() => {
		gone.abort();
	});
	const what = `${items.map(itemName).join("、")} を信頼するか`;
	const answer = await questions.put({
		who: asker.name,
		...(asker.waits === "agent" ? { about: asker.agentId } : {}),
		what,
		title: TRUST_HEADING,
		question: what,
		rows: [{ word: "trust", label: TRUST_CHOSEN }],
		cliRefusal: ONLY_ON_THE_SHEET,
		act: undefined,
		trust: { asker, items },
		gone: gone.signal,
	}).answer;
	stop?.();
	if (answer.kind === "unanswered") return answer;
	const given = answer.kind === "answered" ? answer.trust : undefined;
	return {
		kind: "answered",
		answers: items.map((item) => {
			if (given?.shown.includes(item.key) === false) return undefined;
			const row = given?.checked.find((one) => one.key === item.key);
			if (row === undefined) return { trusted: false };
			return row.parent === undefined
				? { trusted: true }
				: { trusted: true, parent: row.parent };
		}),
	};
}

function itemName(item: TrustItem): string {
	return item.kind === "unit"
		? describeUnit(item.unit)
		: `MCP サーバー ${item.server.name}`;
}

/** The question of trust Agent `agentId`'s start waits for now. */
export function trustAwaited(
	questions: Pick<Questions, "standing">,
	agentId: AgentId,
): StandingQuestion | undefined {
	return questions
		.standing()
		.find(
			({ trust }) =>
				trust?.asker.waits === "agent" && trust.asker.agentId === agentId,
		);
}

type TrustQuestion = StandingQuestion &
	Required<Pick<StandingQuestion, "trust">>;

export interface TrustSheetPorts {
	readonly questions: Pick<
		Questions,
		"answer" | "onChanged" | "standing" | "withdraw"
	>;
	/** The window's modals. */
	readonly window: () => Pick<
		Modals,
		"openWatched" | "updateModal" | "withdraw"
	>;
	/** Who waits for the person's trust is no longer who did. */
	readonly changed: () => void;
}

/** The sheet up now: its id on the page, its modal, and the questions on it. */
interface Up {
	readonly id: string;
	readonly modal: string;
	readonly on: Pick<Modals, "updateModal" | "withdraw">;
}

export class TrustSheet {
	readonly #ports: TrustSheetPorts;
	#up: Up | undefined;
	/** The questions drawn, by id; undefined once an answer took the sheet down, until what stands then is drawn. */
	#drawn: string | undefined = "";
	/** The questions on the sheet are being settled, one after another. */
	#settling = false;

	constructor(ports: TrustSheetPorts) {
		this.#ports = ports;
		ports.questions.onChanged(() => {
			this.#draw();
		});
	}

	#asked(): readonly TrustQuestion[] {
		return this.#ports.questions
			.standing()
			.filter((one): one is TrustQuestion => one.trust !== undefined);
	}

	/** The sheet is what stands in the register. */
	#draw(): void {
		if (this.#settling) return;
		const asked = this.#asked();
		const drawn = asked.map((one) => one.id).join(" ");
		if (drawn === this.#drawn) return;
		this.#drawn = drawn;
		if (asked.length === 0) this.#takeDown();
		else if (this.#up !== undefined)
			this.#up.on.updateModal(this.#up.modal, {
				kind: "trust-review",
				review: review(this.#up.id, asked),
			});
		else this.#open(asked);
		this.#ports.changed();
	}

	#open(asked: readonly TrustQuestion[]): void {
		const on = this.#ports.window();
		const id = randomUUID();
		const modal = on.openWatched(
			{ kind: "trust-review", review: review(id, asked) },
			undefined,
			() => {
				// Not by an answer, which takes it down itself.
				if (this.#up?.id !== id) return;
				this.#up = undefined;
				this.#settle((one) => {
					this.#ports.questions.withdraw(one.id, "withdrawn");
				});
			},
		);
		this.#up = { id, modal, on };
	}

	#takeDown(): void {
		const up = this.#up;
		this.#up = undefined;
		up?.on.withdraw(up.modal);
	}

	/** Settle the questions that stand together, then draw what stands. */
	#settle(one: (question: TrustQuestion) => void): void {
		this.#settling = true;
		try {
			for (const question of this.#asked()) one(question);
		} finally {
			this.#settling = false;
		}
		this.#draw();
	}

	/**
	 * The person's answer: the rows on the sheet as they pressed (`shown`), and
	 * those they checked. A question none of whose rows was there stays asked,
	 * on a sheet of its own; one with a row there and a row not is told which
	 * (`askTrust`). A sheet that is not the one up, a row it does not have, or
	 * a parent that is not one of the row's folders above, throws: an answer to
	 * a question nobody asked is not taken as a yes to anything.
	 */
	answer(
		sheetId: string,
		shown: readonly string[],
		checked: readonly CheckedTrust[],
	): void {
		if (this.#up?.id !== sheetId) {
			throw new Error(
				`the trust sheet ${JSON.stringify(sheetId)} is not the one up`,
			);
		}
		const entries = entriesOf(this.#asked());
		for (const { key, parent } of checked) {
			const entry = entries.find((one) => one.item.key === key);
			if (entry === undefined || !shown.includes(key)) {
				throw new Error(`the trust sheet has no row ${JSON.stringify(key)}`);
			}
			if (
				parent !== undefined &&
				(entry.item.kind !== "unit" || !entry.item.ancestors.includes(parent))
			) {
				throw new Error(
					`${JSON.stringify(parent)} is not a folder the row ${JSON.stringify(key)} can be trusted under`,
				);
			}
		}
		this.#takeDown();
		this.#drawn = undefined;
		this.#settle((one) => {
			if (one.trust.items.some((item) => shown.includes(item.key)))
				this.#ports.questions.answer(one.id, {
					word: "trust",
					trust: { shown, checked },
				});
		});
	}
}

/** The rows of the questions that stand: one for each thing asked, with who waits on it. */
function entriesOf(asked: readonly TrustQuestion[]): readonly TrustEntry[] {
	const entries = new Map<
		string,
		Mutable<Pick<TrustEntry, "item">> & {
			readonly requesters: TrustAsker[];
		}
	>();
	for (const { trust } of asked) {
		const { asker, items } = trust;
		for (const item of items) {
			const entry = entries.get(item.key);
			if (entry === undefined) {
				entries.set(item.key, { item, requesters: [asker] });
				continue;
			}
			if (
				!entry.requesters.some(
					(one) => one.name === asker.name && one.waits === asker.waits,
				)
			)
				entry.requesters.push(asker);
			// What is done there for each who waits on it is said.
			if (
				entry.item.kind === "unit" &&
				item.kind === "unit" &&
				item.because !== undefined
			)
				entry.item = {
					...entry.item,
					because: [
						...(entry.item.because ?? []),
						...item.because.filter(
							(one) =>
								entry.item.kind !== "unit" ||
								entry.item.because?.some((said) =>
									isDeepStrictEqual(said, one),
								) !== true,
						),
					],
				};
			// A server one waiting Agent cannot start without is required,
			// whoever else is also waiting on it.
			if (
				entry.item.kind === "mcp-server" &&
				item.kind === "mcp-server" &&
				item.required &&
				!entry.item.required
			)
				entry.item = { ...entry.item, required: true };
		}
	}
	return [...entries.values()];
}

function review(
	sheetId: string,
	asked: readonly TrustQuestion[],
): TrustReviewWire {
	return { sheetId, hostname: hostname(), entries: entriesOf(asked) };
}
