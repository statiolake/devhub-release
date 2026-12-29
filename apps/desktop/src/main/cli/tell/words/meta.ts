import { pairsOf } from "../../../../model/agentMeta.js";
import { pairWord } from "./agent.js";

/** The key/value pairs an Agent's program left (`agent meta`, `session meta`), one to a line; `whose` has none: that. */
export function metaShown(
	whose: string,
	meta: Readonly<Record<string, string>>,
): string {
	const pairs = pairsOf(meta);
	return pairs.length === 0
		? `${whose} にはメタデータがありません。`
		: pairs.map(pairWord).join("\n");
}
