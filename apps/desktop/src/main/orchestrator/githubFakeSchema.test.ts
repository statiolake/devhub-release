/*
 * The fake GitHub the simulated runs read (`test/fakeGitHub`) answers by a
 * GraphQL schema of its own. Every query DevHub's GitHub source builds
 * (`githubQuery`) must be valid against it: a field the app starts to ask
 * for and the fake does not know fails every reading there (it did, for
 * `PullRequest.headRepository`), and nothing else would say so.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSchema, parse, validate } from "graphql";
import { describe, expect, it } from "vitest";
import {
	githubQuery,
	reviewThreadsQuery,
	type GitHubAsk,
} from "./githubItems.js";

const schema = buildSchema(
	readFileSync(
		join(__dirname, "../../../test/fakeGitHub/schema.graphql"),
		"utf8",
	),
);

const ASKS: Record<string, GitHubAsk> = {
	"the search's page": { search: { after: null } },
	"the search without blockedBy": { search: { after: "c" }, noBlockedBy: true },
	"the registered Projects": { boards: [{ owner: "acme", number: 7 }] },
	"linked items by URL": { linked: ["https://github.com/acme/app/issues/1"] },
	"pull request details": { pulls: ["PR_1"] },
	"all at once": {
		search: { after: null },
		boards: [{ owner: "acme", number: 7 }],
		linked: ["https://github.com/acme/app/pull/2"],
		pulls: ["PR_1"],
	},
};

describe("the fake GitHub's schema", () => {
	it.each(Object.entries(ASKS))("answers every field of %s", (_name, ask) => {
		const errors = validate(schema, parse(githubQuery(ask).query));
		expect(errors.map((one) => one.message)).toEqual([]);
	});

	it("answers every field of the next page of a pull request's review threads", () => {
		const errors = validate(
			schema,
			parse(reviewThreadsQuery("PR_1", "cursor").query),
		);
		expect(errors.map((one) => one.message)).toEqual([]);
	});

	it("is what refuses a field it does not have", () => {
		const { query } = githubQuery({ pulls: ["PR_1"] });
		const errors = validate(
			schema,
			parse(query.replace("baseRefName", "baseRefName notAField")),
		);
		expect(errors.map((one) => one.message)).toEqual([
			'Cannot query field "notAField" on type "PullRequest".',
		]);
	});
});
