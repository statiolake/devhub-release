/**
 * The second look at a gate, per condition kind, said right after an
 * agent made one (`docs/orchestrator.md`, "Gates"): the gate is made at
 * once — nothing is held for a confirmation — and these words follow, so
 * the model reconsiders whether it should wait at all and removes the gate
 * if not.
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
