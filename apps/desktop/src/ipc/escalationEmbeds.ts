/**
 * What an escalation's thread draws from files, read as a conversation reads
 * its embeds (`embeds.ts`) but on this Mac, so an escalation draws whether or
 * not its Agents are still there.
 */

import { family, reads } from "./calls.js";
import { embedCalls } from "./embeds.js";

const embeds = embedCalls();

export const ESCALATION_EMBED_CALLS = family("escalationEmbeds", {
	resolveEscalationPaths: reads(embeds.resolvePaths),
	readEscalationEmbed: reads(embeds.readEmbedFile),
	escalationEmbedSignature: reads(embeds.embedSignature),
});
