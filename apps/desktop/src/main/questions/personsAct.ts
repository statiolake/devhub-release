/**
 * An act of the person's (a key, a press, a line they ran) as what comes of
 * it later asks: whether it is still theirs.
 *
 * Taken where the act is answered, before anything is waited for
 * (`Modals.act`, `Questions.act`), and handed to whatever asks something of
 * it. A question of an act that is still theirs is before them at once, with
 * the keyboard; of one they have typed past, or of nobody's act, it comes up
 * by itself (`model/quiet.ts`), so no key typed ahead of it answers it.
 */
export interface PersonsAct {
	/** They have pressed no key since. */
	theirs(): boolean;
	/**
	 * They answered a question of it: the answer is an act too, and what is
	 * asked next is of that.
	 */
	answered(): void;
}
