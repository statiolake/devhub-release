/**
 * What DevHub writes to GitHub for the Orchestrator, each a write of its
 * own asked for by name: an Issue's "blocked by" (the sync of the plan's
 * dependencies, `model/issueDependencies.ts`) and a workflow's Project
 * placement. With REST, a budget apart from GraphQL's
 * (`docs/orchestrator.md`, "What DevHub reads from GitHub"). Reading back
 * what was written is the reader's (`githubItems.ts`).
 */

import { asRecord } from "../../model/record.js";
import { reasonOf } from "../../model/failure.js";
import { parseProjectRef } from "../../model/projectRef.js";
import { STATUS_FIELD } from "../../model/projectStatus.js";
import type { WorkflowPlacementChange } from "../../model/projectWorkflow.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import {
	type ProjectOwnerKind,
	projectPath,
	repoPath,
} from "../shell/githubRest.js";
import type { GitHubSourcePorts } from "./githubItems.js";
import { githubRefused, issueOfUrl, nodes, str } from "./githubReading.js";
import { saysRateLimit } from "../shell/githubGraphQl.js";

/** What a write goes through: the token, REST, and one GraphQL read before it. */
export type GitHubWritePorts = Pick<
	GitHubSourcePorts,
	"token" | "rest" | "post"
>;

/**
 * One "blocked by" relation to put on GitHub or take off: the blocked
 * Issue's URL and its blocker's.
 */
export interface BlockedByWrite {
	readonly kind: "add" | "remove";
	readonly blocked: string;
	readonly blocker: string;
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
): Promise<readonly { readonly at: number; readonly reason: Reason }[]> {
	if (changes.length === 0) return [];
	const rest = ports.rest;
	const credentials = await ports.token();
	if ("problem" in credentials) throw new Refusal(credentials.problem);
	const token = credentials.token;
	const refused: { at: number; reason: Reason }[] = [];
	for (const [at, change] of changes.entries()) {
		try {
			const blocked = issueOfUrl(change.blocked);
			const blocker = issueOfUrl(change.blocker);
			const read = await rest.get(
				`${repoPath(blocker.owner, blocker.repository)}/issues/${String(blocker.number)}`,
				token,
			);
			const id = asRecord(read.body)?.["id"];
			if (typeof id !== "number")
				throw new Refusal(
					`GitHub gave no id for ${change.blocker}.`,
					`GitHub が ${change.blocker} の ID を返しませんでした。`,
				);
			const path = `${repoPath(blocked.owner, blocked.repository)}/issues/${String(blocked.number)}/dependencies/blocked_by`;
			if (change.kind === "add")
				await rest.write("POST", path, token, { issue_id: id });
			else await rest.write("DELETE", `${path}/${String(id)}`, token);
		} catch (error: unknown) {
			refused.push({ at, reason: reasonOf(error) });
		}
	}
	return refused;
}

/** Reconcile a Project entry point without replacing another person's assignment. */
export async function placeWorkflow(
	ports: GitHubWritePorts,
	url: string,
	project: string,
	change: WorkflowPlacementChange,
): Promise<void> {
	const ref = parseProjectRef(project);
	if (ref === undefined)
		throw new Refusal(
			`Invalid GitHub Project: ${project}`,
			`${project} は GitHub の Project ではありません。`,
		);
	const target = issueOfUrl(url);
	const rest = ports.rest;
	const credentials = await ports.token();
	if ("problem" in credentials) throw new Refusal(credentials.problem);
	const token = credentials.token;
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
		  id state assignees(first:100){totalCount nodes{id login}}
		  projectItems(first:100, includeArchived:false){pageInfo{hasNextPage} nodes{
		   id fullDatabaseId project{id}
		   status:fieldValueByName(name:"${STATUS_FIELD}"){... on ProjectV2ItemFieldSingleSelectValue{name optionId}}
		  }}
		 }}
		}`,
			variables: { issue: url, owner: ref.owner, number: ref.number },
		},
		token,
	);
	if ((answer.errors?.length ?? 0) > 0)
		throw githubRefused(
			(answer.errors ?? []).map((one) => one.message ?? ""),
			(answer.errors ?? []).some(saysRateLimit),
		);
	const initial = asRecord(answer.data);
	const viewerRecord = asRecord(initial?.["viewer"]);
	const viewer = str(viewerRecord?.["id"]);
	const login = str(viewerRecord?.["login"]);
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
			`Could not read an open Issue and its Project (${project}).`,
			`開いている Issue と、その Project (${project}) を読めませんでした。`,
		);
	const assignees = asRecord(issue["assignees"]);
	const assigned = nodes(assignees);
	if (
		viewer === undefined ||
		login === undefined ||
		assignees?.["totalCount"] !== assigned.length
	)
		throw new Refusal(
			"The Issue's assignees could not be verified.",
			"Issue の担当者を確認できませんでした。",
		);
	const items = asRecord(issue["projectItems"]);
	const existing = nodes(items).find(
		(one) => str(asRecord(one["project"])?.["id"]) === projectId,
	);
	if (
		existing === undefined &&
		asRecord(items?.["pageInfo"])?.["hasNextPage"] !== false
	)
		throw new Refusal(
			"The Issue's Project membership could not be verified.",
			"Issue が Project に入っているか確認できませんでした。",
		);
	const status = asRecord(existing?.["status"]);
	const lane = str(status?.["name"]) ?? null;
	const byLogin = new Map(
		assigned.flatMap((one) => {
			const name = str(one["login"]);
			return name === undefined ? [] : [[name.toLowerCase(), name] as const];
		}),
	);
	if (byLogin.size !== assigned.length)
		throw new Refusal(
			"The Issue's assignees could not be verified.",
			"Issue の担当者を確認できませんでした。",
		);
	if (
		(existing !== undefined) !== change.onProject ||
		lane !== change.expected.lane ||
		change.expected.assignees.length !== byLogin.size ||
		change.expected.assignees.some((one) => !byLogin.has(one.toLowerCase()))
	)
		throw new Refusal(
			"The Issue placement changed before the workflow update.",
			"更新する前に、GitHub で Issue の担当者か列が変わっていました。",
		);
	if (assigned.some((one) => str(one["id"]) !== viewer)) {
		throw new Refusal(
			"The Issue is assigned to someone else.",
			"この Issue はほかの人に割り当てられています。",
		);
	}
	const wantedLane = change.entry.lane;
	const wanted =
		change.entry.assign_to_me === true ? [login] : [...byLogin.values()];
	const additions = wanted.filter((name) => !byLogin.has(name.toLowerCase()));
	const boardPath = projectPath(ownerKind, ref);
	// The Status field and its option, as REST numbers them: REST's own
	// ids for REST's own write.
	let fieldId: number | undefined;
	let optionId: string | undefined;
	if (wantedLane !== undefined && wantedLane !== lane) {
		const fields = await rest.get(`${boardPath}/fields?per_page=100`, token);
		const field = (Array.isArray(fields.body) ? fields.body : [])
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
				`No unique Status option "${String(wantedLane)}" in ${project}.`,
				`${project} の Status に「${String(wantedLane)}」がないか、2 つ以上あります。`,
			);
	}
	const issuePath = `${repoPath(target.owner, target.repository)}/issues/${String(target.number)}`;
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
		if (item === undefined)
			throw new Refusal(
				"GitHub did not return a Project item id.",
				"GitHub が Project の項目の ID を返しませんでした。",
			);
	}
	if (fieldId !== undefined && !Number.isSafeInteger(item))
		throw new Refusal(
			"GitHub did not give the Project item's id.",
			"GitHub が Project の項目の ID を返しませんでした。",
		);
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
				`GitHub moved Project item ${node}, not the Issue's ${known}.`,
				"GitHub が、この Issue のものではない Project の項目を動かしました。",
			);
	}
	// REST assigns by login and silently leaves out whom it will not
	// assign: its answer is checked, never trusted.
	if (additions.length > 0) {
		const after = asRecord(
			await rest.write("POST", `${issuePath}/assignees`, token, {
				assignees: additions,
			}),
		);
		const now = new Set(
			(Array.isArray(after?.["assignees"]) ? after["assignees"] : []).flatMap(
				(one) => {
					const name = str(asRecord(one)?.["login"]);
					return name === undefined ? [] : [name.toLowerCase()];
				},
			),
		);
		const missed = additions.filter((name) => !now.has(name.toLowerCase()));
		if (missed.length > 0)
			throw new Refusal(
				`GitHub did not assign ${missed.join(", ")} (no access to the repository?).`,
				`GitHub は ${missed.join(", ")} を割り当てませんでした。リポジトリへのアクセスを確かめてください。`,
			);
	}
}
