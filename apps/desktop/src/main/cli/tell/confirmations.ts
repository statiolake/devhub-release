/**
 * Pending confirmations: a risky command an agent asked for, held instead
 * of run, until the same agent says `devhub --tell sure <id>`
 * (`docs/orchestrator.md`, "Gates: a second look").
 *
 * Generic: a registry of operations by a random id, each with the agent it
 * was given to. In memory only — a restart clears it — and an agent's ids
 * are cleared when it ends (its turn ends, it stops or exits:
 * `TellMemory.observe`). Each id is used once. Only gate creation uses it
 * now (`GATE_RECONSIDER`).
 */

import { randomUUID } from "node:crypto";

/** One held operation, as it was asked. */
export interface PendingConfirmation<T> {
	readonly agentId: string;
	readonly payload: T;
}

export type TakenConfirmation<T> =
	| { readonly kind: "ok"; readonly payload: T }
	| { readonly kind: "not_found" }
	| { readonly kind: "other_agent" };

export class Confirmations<T> {
	readonly #pending = new Map<string, PendingConfirmation<T>>();

	/** Held for `agentId`: its id, a random UUID. */
	add(agentId: string, payload: T): string {
		const id = randomUUID();
		this.#pending.set(id, { agentId, payload });
		return id;
	}

	/**
	 * The operation `id` holds, taken (used once) when `agentId` is the agent
	 * it was given to. Another agent is refused and the id stays.
	 */
	take(id: string, agentId: string | undefined): TakenConfirmation<T> {
		const held = this.#pending.get(id);
		if (held === undefined) return { kind: "not_found" };
		if (held.agentId !== agentId) return { kind: "other_agent" };
		this.#pending.delete(id);
		return { kind: "ok", payload: held.payload };
	}

	/** Every id given to `agentId`, cleared: it ended. */
	clearAgent(agentId: string): void {
		for (const [id, held] of [...this.#pending])
			if (held.agentId === agentId) this.#pending.delete(id);
	}

	/** The agents holding ids now. */
	agents(): ReadonlySet<string> {
		return new Set([...this.#pending.values()].map((one) => one.agentId));
	}

	get size(): number {
		return this.#pending.size;
	}
}

/** What an unknown, used or cleared id answers. */
export function confirmNotFound(id: string): string {
	return `confirm id ${id} は見つからないか期限切れです (not found or expired)。もう一度コマンドを実行してください。`;
}

/** The line every held operation ends with. */
export function sureLine(id: string): string {
	return `それでも進める場合は devhub --tell sure ${id} を実行してください。`;
}

/**
 * The second look at a gate, per condition kind, in one place: phrased so
 * the model really reconsiders whether it should wait at all.
 */
export const GATE_RECONSIDER: Readonly<
	Record<"external" | "cmd" | "time" | "changed", string>
> = {
	external:
		"本当にこのゲートが必要ですか？ 他のメンバーの作業待ちなら、その Issue／PR を相手にアサインすれば起こされなくなります。他のタスクの完了待ちなら、ゲートではなくタスク間の依存関係（task after）にしてください。",
	cmd: "本当にこのゲートが必要ですか？ 他のメンバーの作業待ちなら、その Issue／PR を相手にアサインすれば起こされなくなります。他のタスクの完了待ちなら、ゲートではなくタスク間の依存関係（task after）にしてください。",
	time: "これは本当に時刻がきっかけですか？ 誰かからの連絡を待っているなら external: を使ってください。",
	changed:
		"本当にこの Issue／PR の変化を待つ必要がありますか？ 相手の作業待ちなら、アサインで表せないか確認してください。",
};

/** The prompts for a gate's condition kinds, each text once, in order. */
export function gateReconsiderWords(kinds: readonly string[]): string[] {
	const out: string[] = [];
	for (const kind of kinds) {
		const words = (GATE_RECONSIDER as Record<string, string | undefined>)[kind];
		if (words !== undefined && !out.includes(words)) out.push(words);
	}
	return out;
}
