/**
 * What DevHub writes to GitHub for the Orchestrator, each a write of its
 * own asked for by name: an Issue's "blocked by" (the sync of the plan's
 * dependencies, `model/issueDependencies.ts`) and a workflow's Project
 * placement. With REST, a budget apart from GraphQL's
 * (`docs/orchestrator.md`, "What DevHub reads from GitHub"). Reading back
 * what was written is the reader's (`githubItems.ts`).
 */

import { tokenOf } from "../shell/ghCli.js";
import { type IssueReference, issueUrl, loginKey } from "../../model/github.js";
import { asRecord, listIn } from "../../model/record.js";
import { reasonOf } from "../../model/failure.js";
import { parseProjectRef } from "../../model/projectRef.js";
import { STATUS_FIELD } from "../../model/projectStatus.js";
import type { WorkflowPlacementChange } from "../../model/projectWorkflow.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import {
	type ProjectOwnerKind,
	projectPath,
	itemPath,
} from "../shell/githubRest.js";
import { GITHUB_PAGE } from "../shell/githubHttp.js";
import type { GitHubSourcePorts } from "./githubItems.js";
import { login, nodes, str } from "./githubReading.js";
import { graphQlRefusal } from "../shell/githubGraphQl.js";

/** What a write goes through: the token, REST, and one GraphQL read before it. */
export type GitHubWritePorts = Pick<
	GitHubSourcePorts,
	"token" | "rest" | "post"
>;

/** One "blocked by" relation to put on GitHub or take off. */
export interface BlockedByWrite {
	readonly kind: "add" | "remove";
	readonly blocked: IssueReference;
	readonly blocker: IssueReference;
}

/** A write GitHub refused: which of those asked, and why. */
export interface RefusedWrite {
	readonly at: number;
	readonly reason: Reason;
}

/**
 * GitHub's "blocked by" relations written, with REST (`POST` / `DELETE
 * /repos/{o}/{r}/issues/{n}/dependencies/blocked_by`), one request a
 * change, after the blocker's REST id (`GET …/issues/{n}`, conditional);
 * the dependency sync's own writes (`OrchestratorService`, "Dependencies
 * and GitHub's blocked-by"), rate-limited there. Refused whole, thrown,
 * when none can be sent (no REST client, no token); otherwise each
 * change GitHub refused, or that could not be sent, with its words.
 */
export async function writeBlockedBy(
	ports: GitHubWritePorts,
	changes: readonly BlockedByWrite[],
): Promise<readonly RefusedWrite[]> {
	if (changes.length === 0) return [];
	const rest = ports.rest;
	const token = tokenOf(await ports.token());
	const refused: RefusedWrite[] = [];
	for (const [at, change] of changes.entries()) {
		try {
			const read = await rest.get(itemPath("issues", change.blocker), token);
			const id = asRecord(read.body)?.["id"];
			if (typeof id !== "number")
				throw new Refusal(
					`GitHub が ${issueUrl(change.blocker)} の ID を返しませんでした。`,
				);
			const path = `${itemPath("issues", change.blocked)}/dependencies/blocked_by`;
			if (change.kind === "add")
				await rest.write("POST", path, token, { issue_id: id });
			else await rest.write("DELETE", `${path}/${String(id)}`, token);
		} catch (error: unknown) {
			refused.push({ at, reason: reasonOf(error) });
		}
	}
	return refused;
}

/** The logins of `accounts`, each by the key two spellings of one share. */
function byLoginKey(accounts: readonly unknown[]): Map<string, string> {
	return new Map(
		accounts.flatMap((one) => {
			const name = login(one);
			return name === undefined ? [] : [[loginKey(name), name] as const];
		}),
	);
}

/** Reconcile a Project entry point without replacing another person's assignment. */
export async function placeWorkflow(
	ports: GitHubWritePorts,
	target: IssueReference,
	project: string,
	change: WorkflowPlacementChange,
): Promise<void> {
	const ref = parseProjectRef(project);
	if (ref === undefined)
		throw new Refusal(`${project} は GitHub の Project ではありません。`);
	const rest = ports.rest;
	const token = tokenOf(await ports.token());
	// The verification is one GraphQL read: REST cannot list an Issue's
	// Project items (only a Project's), nor say a Project owner's kind
	// without a 404 to tell it.
	const answer = await ports.post(
		{
			query: `query($issue:URI!, $owner:String!, $number:Int!){
		 viewer { id login }
		 owner:repositoryOwner(login:$owner){ __typename ... on ProjectV2Owner{
		  projectV2(number:$number){ id }
		 }}
		 issue:resource(url:$issue){ ... on Issue{
		  id state assignees(first:${String(GITHUB_PAGE)}){totalCount nodes{id login}}
		  projectItems(first:${String(GITHUB_PAGE)}, includeArchived:false){pageInfo{hasNextPage} nodes{
		   id fullDatabaseId project{id}
		   status:fieldValueByName(name:"${STATUS_FIELD}"){... on ProjectV2ItemFieldSingleSelectValue{name optionId}}
		  }}
		 }}
		}`,
			variables: {
				issue: issueUrl(target),
				owner: ref.owner,
				number: ref.number,
			},
		},
		token,
	);
	if (answer.errors?.length) throw graphQlRefusal(answer.errors);
	const initial = asRecord(answer.data);
	const viewerRecord = asRecord(initial?.["viewer"]);
	const viewer = str(viewerRecord?.["id"]);
	const me = login(viewerRecord);
	const issue = asRecord(initial?.["issue"]);
	const issueId = str(issue?.["id"]);
	const owner = asRecord(initial?.["owner"]);
	const ownerKind: ProjectOwnerKind | undefined =
		owner?.["__typename"] === "Organization"
			? "orgs"
			: owner?.["__typename"] === "User"
				? "users"
				: undefined;
	const board = asRecord(owner?.["projectV2"]);
	const projectId = str(board?.["id"]);
	if (
		issueId === undefined ||
		issue?.["state"] !== "OPEN" ||
		projectId === undefined ||
		ownerKind === undefined
	)
		throw new Refusal(
			`開いている Issue と、その Project (${project}) を読めませんでした。`,
		);
	const assignees = asRecord(issue["assignees"]);
	const assigned = nodes(assignees);
	const byLogin = byLoginKey(assigned);
	if (
		viewer === undefined ||
		me === undefined ||
		assignees?.["totalCount"] !== assigned.length ||
		byLogin.size !== assigned.length
	)
		throw new Refusal("Issue の担当者を確認できませんでした。");
	const items = asRecord(issue["projectItems"]);
	const existing = nodes(items).find(
		(one) => str(asRecord(one["project"])?.["id"]) === projectId,
	);
	if (
		existing === undefined &&
		asRecord(items?.["pageInfo"])?.["hasNextPage"] !== false
	)
		throw new Refusal("Issue が Project に入っているか確認できませんでした。");
	const status = asRecord(existing?.["status"]);
	const lane = str(status?.["name"]) ?? null;
	if (
		(existing !== undefined) !== change.onProject ||
		lane !== change.expected.lane ||
		change.expected.assignees.length !== byLogin.size ||
		change.expected.assignees.some((one) => !byLogin.has(loginKey(one)))
	)
		throw new Refusal(
			"更新する前に、GitHub で Issue の担当者か列が変わっていました。",
		);
	if (assigned.some((one) => str(one["id"]) !== viewer)) {
		throw new Refusal("この Issue はほかの人に割り当てられています。");
	}
	const wantedLane = change.entry.lane;
	const wanted =
		change.entry.assign_to_me === true ? [me] : [...byLogin.values()];
	const additions = wanted.filter((name) => !byLogin.has(loginKey(name)));
	const boardPath = projectPath(ownerKind, ref);
	// The Status field and its option, as REST numbers them: REST's own
	// ids for REST's own write.
	let fieldId: number | undefined;
	let optionId: string | undefined;
	if (wantedLane !== undefined && wantedLane !== lane) {
		const fields = await rest.get(
			`${boardPath}/fields?per_page=${String(GITHUB_PAGE)}`,
			token,
		);
		const field = listIn(fields.body)
			.map(asRecord)
			.find(
				(one) =>
					one?.["name"] === STATUS_FIELD &&
					one["data_type"] === "single_select",
			);
		fieldId = typeof field?.["id"] === "number" ? field["id"] : undefined;
		const options = Array.isArray(field?.["options"])
			? (field["options"] as unknown[]).map(asRecord)
			: [];
		const named = options.filter((one) => {
			const name = one?.["name"];
			return (
				(typeof name === "string" ? name : str(asRecord(name)?.["raw"])) ===
				wantedLane
			);
		});
		optionId = named.length === 1 ? str(named[0]?.["id"]) : undefined;
		if (fieldId === undefined || optionId === undefined)
			throw new Refusal(
				`${project} の Status に「${String(wantedLane)}」がないか、2 つ以上あります。`,
			);
	}
	let item: number | undefined =
		existing === undefined
			? undefined
			: Number(existing["fullDatabaseId"] ?? Number.NaN);
	if (item === undefined) {
		const added = asRecord(
			await rest.write("POST", `${boardPath}/items`, token, {
				type: "Issue",
				owner: target.owner,
				repo: target.repository,
				number: target.number,
			}),
		);
		item = typeof added?.["id"] === "number" ? added["id"] : undefined;
	}
	if (
		item === undefined ||
		(fieldId !== undefined && !Number.isSafeInteger(item))
	)
		throw new Refusal("GitHub が Project の項目の ID を返しませんでした。");
	if (fieldId !== undefined) {
		const patched = asRecord(
			await rest.write("PATCH", `${boardPath}/items/${String(item)}`, token, {
				fields: [{ id: fieldId, value: optionId }],
			}),
		);
		// GraphQL's database id taken for REST's item id: the answer says
		// whether it was the same item.
		const node = str(patched?.["node_id"]);
		const known = str(existing?.["id"]);
		if (node !== undefined && known !== undefined && node !== known)
			throw new Refusal(
				`GitHub が、この Issue のもの (${known}) ではない Project の項目 (${node}) を動かしました。`,
			);
	}
	// REST assigns by login and silently leaves out whom it will not
	// assign: its answer is checked, never trusted.
	if (additions.length > 0) {
		const after = asRecord(
			await rest.write(
				"POST",
				`${itemPath("issues", target)}/assignees`,
				token,
				{
					assignees: additions,
				},
			),
		);
		const now = byLoginKey(
			Array.isArray(after?.["assignees"]) ? after["assignees"] : [],
		);
		const missed = additions.filter((name) => !now.has(loginKey(name)));
		if (missed.length > 0)
			throw new Refusal(
				`GitHub は ${missed.join(", ")} を割り当てませんでした。リポジトリへのアクセスを確かめてください。`,
			);
	}
}
