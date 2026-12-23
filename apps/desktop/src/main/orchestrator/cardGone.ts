import { Refusal } from "../../model/refusal.js";

/**
 * GitHub's definitive answer that a card (an Issue or a pull request) is not
 * there for this token: not found, or no access. Thrown by the on-demand read
 * (`GitHubItemsSource.readNow`) in place of a plain error, so a caller can
 * tell it from a failure that may pass (the rate limit, a timeout, GitHub's
 * own error), which is never taken as an answer about the card.
 */
export class CardGoneError extends Refusal {
	constructor(
		readonly url: string,
		message: string,
	) {
		super(
			message,
			`GitHub に ${url} がありません。消えたか、DevHub の使うトークンでは読めません。`,
		);
		this.name = "CardGoneError";
	}
}

/** The GraphQL error types that answer for the card itself: it is not there, or not this token's to read. */
export const CARD_GONE_TYPES: readonly string[] = ["NOT_FOUND", "FORBIDDEN"];
