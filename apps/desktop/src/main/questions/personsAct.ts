/**
 * An act of the person's (a key, a press, a line they ran), as what is asked of
 * it later asks: whether it is still theirs (`docs/window-and-pages.md`).
 */
export interface PersonsAct {
	/** They have pressed no key since. */
	theirs(): boolean;
	/** They answered a question of it: what is asked next is of that answer. */
	answered(): void;
}
