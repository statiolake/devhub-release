/** Answers of a GitHub that is not there, for a test's `fetch`. */

import { vi } from "vitest";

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

/** A GitHub with one answer, given by the test's `fetch`. */
export function answers(body: unknown, headers: Record<string, string> = {}) {
	const fetchMock = vi.fn().mockResolvedValue(reply(200, body, headers));
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}
