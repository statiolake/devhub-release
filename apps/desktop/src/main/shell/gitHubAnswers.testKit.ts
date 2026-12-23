/** Answers of a GitHub that is not there, for a test's `fetch`. */

import { vi } from "vitest";

/** GitHub's answer, as the one round trip returns it. */
export function answers(body: unknown, headers: Record<string, string> = {}) {
	const fetchMock = vi.fn().mockResolvedValue({
		ok: true,
		status: 200,
		headers: new Headers(headers),
		json: () => Promise.resolve(body),
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

/** One answer, for a `fetch` that gives several. */
export function reply(
	status: number,
	body: unknown,
	headers: Record<string, string> = {},
) {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: new Headers(headers),
		json: () => Promise.resolve(body),
	};
}
