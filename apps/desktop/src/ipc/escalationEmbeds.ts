/**
 * What an escalation's thread draws from files — a screenshot, an SVG, a
 * diagram file — read the way a conversation reads its embeds (the same
 * readers, the same rules: absolute, a kind an embed draws) on this Mac, so
 * an escalation draws whether or not its Agents are still there.
 */

import { family, reads } from "./calls.js";
import { embedCalls } from "./embeds.js";

const embeds = embedCalls();

export const ESCALATION_EMBED_CALLS = family("escalationEmbeds", {
	resolveEscalationPaths: reads(embeds.resolvePaths),
	readEscalationEmbed: reads(embeds.readEmbedFile),
	escalationEmbedSignature: reads(embeds.embedSignature),
});
