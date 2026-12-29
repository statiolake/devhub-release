/** What DevHub ran in a page and the page threw. */

/** An exception thrown in the page, as Chromium tells of one. */
export interface ExceptionDetails {
	readonly text?: string;
	readonly exception?: { readonly description?: string };
}

/** What an exception said, in the page's own words: scrubbed (`programSaid`) by whoever puts them in a sentence. */
export function thrownWords(
	{ exception, text }: ExceptionDetails = {},
	unsaid = "例外",
): string {
	return exception?.description ?? text ?? unsaid;
}

/** What Chromium answers an evaluation with. */
export interface EvaluateResult {
	readonly result: { readonly value?: unknown };
	readonly exceptionDetails?: ExceptionDetails;
}
