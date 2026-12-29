/**
 * `act`, once this turn of the event loop is over, however many times it was
 * asked for in it: what follows several changes made together reads them once.
 */
export function onceSoon(act: () => void): () => void {
	let due = false;
	return () => {
		if (due) return;
		due = true;
		setImmediate(() => {
			due = false;
			act();
		});
	};
}
