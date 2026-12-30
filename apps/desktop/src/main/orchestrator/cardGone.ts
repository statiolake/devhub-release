import { Refusal } from "../../model/refusal.js";

export const notSeen = (url: string): string =>
	`GitHub に ${url} がないか、DevHub の使うトークンでは読めません。`;

/**
 * GitHub's definitive answer that a card is not there for this token: not
 * found, or no access. A failure that may pass (the rate limit, a timeout,
 * GitHub's own error) is never taken as an answer about the card.
 */
export class CardGoneError extends Refusal {
	constructor(
		readonly url: string,
		said?: string,
	) {
		const gone = notSeen(url);
		super(said === undefined ? gone : `${gone} (${said})`, gone);
		this.name = "CardGoneError";
	}
}

/** Of GraphQL's errors. */
export const CARD_GONE_TYPES: readonly string[] = ["NOT_FOUND", "FORBIDDEN"];
