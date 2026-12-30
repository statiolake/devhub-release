/**
 * The second look at a gate an Agent just made (`docs/orchestrator.md`,
 * "Gates").
 */

import type { GateTerm } from "../../../model/gateTerms.js";

export const GATE_RECONSIDER: Readonly<Record<GateTerm["kind"], string>> = {
	external:
		"本当にこのゲートが必要ですか？ 他のメンバーの作業待ちなら、その Issue／PR の担当者を相手にすれば起こされなくなります。他のタスクの完了待ちなら、ゲートではなくタスク間の依存関係（task after）にしてください。",
	time: "これは本当に時刻がきっかけですか？ 誰かからの連絡を待っているなら external: を使ってください。",
	changed:
		"本当にこの Issue／PR の変化を待つ必要がありますか？ 相手の作業待ちなら、担当者で表せないか確認してください。",
};

export function gateReconsiderWords(
	kinds: readonly GateTerm["kind"][],
): string[] {
	return [...new Set(kinds.map((kind) => GATE_RECONSIDER[kind]))];
}
