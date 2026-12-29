/**
 * OpenCode's sessions as DevHub reads them, from what `opencode session list
 * --format json` and `opencode export` (1.19.6) really printed
 * (`./fixtures/session-*.json`, captured without an account).
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SessionNotResumable } from "../failures.js";
import {
	opencodePaneSession,
	opencodePastSessions,
	opencodePreview,
	parseOpencodeListing,
} from "./sessions.js";

function fixture(name: string): string {
	return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
}

const LISTED = parseOpencodeListing(fixture("session-list.json"));

describe("OpenCode's sessions", () => {
	it("reads the listing, and nothing printed as no sessions", () => {
		expect(LISTED.length).toBeGreaterThan(1);
		expect(LISTED[0]).toEqual({
			id: "ses_df90626a4ffeZH83cFhqv2ECcb",
			title: "ONE-word reply request (fork #1)",
			updated: expect.any(Number),
			directory: "/home/user/project",
		});
		expect(parseOpencodeListing("")).toEqual([]);
		expect(() => parseOpencodeListing("{}")).toThrow(/not print a list/);
	});

	it("leaves out a session whose id leads out of its folder, and lists the rest", () => {
		const listing = [{ id: "../elsewhere" }, { id: "ses_1" }];
		expect(
			parseOpencodeListing(JSON.stringify(listing)).map((one) => one.id),
		).toEqual(["ses_1"]);
	});

	it("offers the sessions of the folder and its checkouts, newest first", () => {
		const here = opencodePastSessions(LISTED, "/home/user/project", [], 50);
		expect(here.map((session) => session.id)).toEqual(
			[...LISTED]
				.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
				.map((session) => session.id),
		);
		expect(here[0]).toMatchObject({
			title: "ONE-word reply request (fork #1)",
			cwd: "/home/user/project",
			resumableHere: true,
		});
		expect(opencodePastSessions(LISTED, "/home/user/other", [], 50)).toEqual(
			[],
		);
		expect(
			opencodePastSessions(LISTED, "/home/user/other", ["/home/user"], 50),
		).toHaveLength(LISTED.length);
		expect(
			opencodePastSessions(LISTED, "/home/user/project", [], 2),
		).toHaveLength(2);
	});

	it("previews a session's last words, the person's and the agent's", () => {
		expect(opencodePreview(fixture("session-export.json"))).toEqual([
			{ role: "person", text: "Reply with just the word ONE." },
			{ role: "agent", text: "ONE" },
			{ role: "person", text: "Reply with just the word TWO." },
			{ role: "agent", text: "TWO" },
		]);
		expect(opencodePreview(fixture("session-export.json")).slice(-1)).toEqual([
			{ role: "agent", text: "TWO" },
		]);
	});

	it("takes the session of a terminal OpenCode as its folder's newest", () => {
		expect(
			opencodePaneSession(
				["zsh", "opencode"],
				LISTED,
				"/home/user/project",
				"pane 7",
			),
		).toBe("ses_df90626a4ffeZH83cFhqv2ECcb");
	});

	it("refuses when no OpenCode runs in the pane, or it has no session yet", () => {
		expect(() =>
			opencodePaneSession(["zsh"], LISTED, "/home/user/project", "pane 7"),
		).toThrow(SessionNotResumable);
		expect(() =>
			opencodePaneSession(
				["zsh", "opencode"],
				[],
				"/home/user/project",
				"pane 7",
			),
		).toThrow(/まだ \/home\/user\/project のセッションがありません/);
	});
});
