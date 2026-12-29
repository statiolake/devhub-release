/**
 * The second look at a gate, per condition kind, said right after an
 * agent made one (`docs/orchestrator.md`, "Gates"): the gate is made at
 * once — nothing is held for a confirmation — and these words follow, so
 * the model reconsiders whether it should wait at all and removes the gate
 * if not.
 */

import type { GateTerm } from "../../../model/gateTerms.js";

export const GATE_RECONSIDER: Readonly<Record<GateTerm["kind"], string>> = {
	external:
		"本当にこのゲートが必要ですか？ 他のメンバーの作業待ちなら、その Issue／PR の担当者を相手にすれば起こされなくなります。他のタスクの完了待ちなら、ゲートではなくタスク間の依存関係（task after）にしてください。",
	time: "これは本当に時刻がきっかけですか？ 誰かからの連絡を待っているなら external: を使ってください。",
	changed:
		"本当にこの Issue／PR の変化を待つ必要がありますか？ 相手の作業待ちなら、担当者で表せないか確認してください。",
};

/** The prompts for a gate's condition kinds, each text once, in order. */
export function gateReconsiderWords(
	kinds: readonly GateTerm["kind"][],
): string[] {
	return [...new Set(kinds.map((kind) => GATE_RECONSIDER[kind]))];
}
