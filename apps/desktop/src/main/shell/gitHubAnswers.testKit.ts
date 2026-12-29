/** Answers of a GitHub that is not there, for a test's `fetch`. */

import { vi } from "vitest";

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

/** The one answer of a GitHub asked once or more: `fetch` in the test gives it. */
export function answers(body: unknown, headers: Record<string, string> = {}) {
	const fetchMock = vi.fn().mockResolvedValue(reply(200, body, headers));
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}
