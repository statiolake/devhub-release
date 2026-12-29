/**
 * `work`'s answer, or `late` once `waitMs` has passed without it: nobody
 * waits longer, and `work` goes on. A failure after that is `work`'s
 * holder's to hear.
 */
export async function orLate<T, const Late>(
	work: Promise<T>,
	waitMs: number,
	late: Late,
): Promise<T | Late> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const waited = new Promise<Late>((resolve) => {
		timer = setTimeout(() => {
			resolve(late);
		}, waitMs);
	});
	try {
		return await Promise.race([work, waited]);
	} finally {
		clearTimeout(timer);
	}
}
