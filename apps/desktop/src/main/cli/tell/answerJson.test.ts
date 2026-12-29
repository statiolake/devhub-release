import { describe, expect, it } from "vitest";
import type { NamedItem } from "../../../model/github.js";
import { knownItem, pullState } from "../../../model/github.testKit.js";
import { answerJson } from "./answerJson.js";

const ISSUE: NamedItem = {
	owner: "acme",
	repository: "app",
	number: 1,
	kind: "issue",
};

const PULL = knownItem("https://github.com/acme/app/pull/9", {
	nodeId: "PR_9",
	title: "Fix login",
	pull: pullState(),
	assignees: [],
	assignedToMe: false,
	updatedAt: "2026-01-01T00:00:00Z",
	comments: { count: 0 },
	related: [],
	conflict: false,
	asked: null,
});

describe("an answer's data as --json prints it", () => {
	it("says a neglected task's state is overdue only where it is", () => {
		const state = { kind: "neglected", on: { kind: "pass" } };
		expect(
			answerJson({ tasks: [{ id: 1, state: { ...state, overdue: false } }] }),
		).toEqual({ tasks: [{ id: 1, state }] });
		expect(answerJson({ ...state, overdue: true })).toEqual({
			...state,
			overdue: true,
		});
	});

	it("gives an item its page and says what is not read of it", () => {
		expect(answerJson({ tasks: [{ id: 1, issue: ISSUE }] })).toEqual({
			tasks: [
				{
					id: 1,
					issue: {
						...ISSUE,
						url: "https://github.com/acme/app/issues/1",
						unread: [
							"nodeId",
							"title",
							"state",
							"boards",
							"assignees",
							"assignedToMe",
							"updatedAt",
							"comments",
							"related",
							"blockedBy",
							"asked",
						],
					},
				},
			],
		});
	});

	it("does not call unread what was read and is none", () => {
		expect(answerJson(PULL)).toMatchObject({
			url: "https://github.com/acme/app/pull/9",
			unread: [
				"pull.awaiting",
				"pull.commentMarkers",
				"pull.authoredByMe",
				"pull.additions",
				"pull.deletions",
				"pull.base",
				"pull.headRepo",
				"pull.headBranch",
			],
		});
	});

	it("asks no more of an Issue's blocker than its name and state", () => {
		const blocker = { ...ISSUE, nodeId: "I_1", title: "First", state: "open" };
		expect(answerJson([blocker])).toEqual([
			{ ...blocker, url: "https://github.com/acme/app/issues/1" },
		]);
	});

	it("leaves everything else as it is", () => {
		const data = { state: "waiting", n: null, list: [1, "a"], kind: "issue" };
		expect(answerJson(data)).toEqual(data);
		expect(answerJson(null)).toBeNull();
	});
});
