/**
 * What a page asks of a Neovim while its attach is being answered: held,
 * and sent once the answer says where the UI is (`neovimApi.ts`).
 *
 * An attach does not know where the UI will run until main answers: in the
 * Neovim host (calls on its port) or in main (calls as IPC). Before the
 * answer a call went as IPC, to main, which had no UI of its own for a
 * hosted one and dropped it. Over a slow link (an SSH host) the answer takes
 * a second or more, the editor is already drawn (main attached it at its
 * pane's size first), and the keys typed meanwhile — the click that put the
 * keys there, then the first keys — were lost. Held here, they go in order
 * once the answer has come, wherever it says.
 */
export class AttachHold {
	readonly #held = new Map<string, (() => void)[]>();

	/** An attach for `key` begins; the returned function ends it and sends what was held. */
	begin(key: string): () => void {
		const held: (() => void)[] = [];
		this.#held.set(key, held);
		return () => {
			if (this.#held.get(key) === held) this.#held.delete(key);
			for (const send of held) send();
		};
	}

	/** `send` held while `key`'s attach is answered; `false`: none is, send now. */
	hold(key: string, send: () => void): boolean {
		const held = this.#held.get(key);
		if (held === undefined) return false;
		held.push(send);
		return true;
	}
}
