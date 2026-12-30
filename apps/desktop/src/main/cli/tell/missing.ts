import { Refusal } from "../../../model/refusal.js";

/**
 * Every missing or wrong choice of one command, refused together and before
 * anything runs. A verb that refuses so is one `writtenLines.testKit.ts` runs
 * for the lines DevHub writes: what it asks for is not in its card.
 */
export function refuseMissing(missing: readonly string[]): void {
	if (missing.length === 0) return;
	throw new Refusal(missing.join("\n"));
}
