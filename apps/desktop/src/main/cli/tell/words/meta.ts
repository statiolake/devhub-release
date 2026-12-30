import { pairsOf } from "../../../../model/agentMeta.js";
import { pairWord } from "./agent.js";

export function metaShown(
	whose: string,
	meta: Readonly<Record<string, string>>,
): string {
	const pairs = pairsOf(meta);
	return pairs.length === 0
		? `${whose} にはメタデータがありません。`
		: pairs.map(pairWord).join("\n");
}
