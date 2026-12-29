/**
 * An answer's data as `--json` prints it: what the command answered, with each
 * GitHub item in it completed for a reader that has nothing but the text.
 *
 * Inside DevHub an item says what was read of it by having it: a field not
 * read is absent. In the text, absent could as well mean there is none, and an
 * item has no address. So wherever an item stands in an answer, `url` is its
 * page and `unread` names what DevHub has not read of it.
 *
 * A 放置 task's state (`TaskState`) says `overdue` only where it is.
 */

import { isOneOf } from "../../../model/oneOf.js";
import { isRecord } from "../../../model/record.js";
import {
	type GitHubItem,
	gitHubItemUrl,
	type KnownItem,
	type PullState,
	GITHUB_ITEM_KINDS,
} from "../../../model/github.js";

/** What a field that is not there says: there is none of it, or it is not read. */
type WhenAbsent = "none" | "unread";

const PULL_FIELDS: Readonly<Record<keyof PullState, WhenAbsent>> = {
	conversations: "unread",
	review: "none",
	checks: "none",
	head: "none",
	awaiting: "unread",
	commentMarkers: "unread",
	authoredByMe: "unread",
	additions: "unread",
	deletions: "unread",
	base: "unread",
	headRepo: "unread",
	headBranch: "unread",
};

const ITEM_FIELDS: Readonly<
	Record<Exclude<keyof KnownItem, keyof GitHubItem>, WhenAbsent>
> = {
	nodeId: "unread",
	title: "unread",
	state: "unread",
	stateReason: "none",
	boards: "unread",
	boardsUnread: "none",
	pull: "unread",
	assignees: "unread",
	assignedToMe: "unread",
	updatedAt: "unread",
	comments: "unread",
	related: "unread",
	relatedUnknown: "none",
	blockedBy: "unread",
	conflict: "unread",
	asked: "unread",
	stateAhead: "none",
};

/** The fields only one of the two kinds has: of the other nothing is unread. */
const ONLY_OF: Readonly<Partial<Record<string, GitHubItem["kind"]>>> = {
	pull: "pull",
	conflict: "pull",
	blockedBy: "issue",
};

type Fields = Readonly<Record<string, unknown>>;

export function answerJson(data: unknown): unknown {
	if (Array.isArray(data)) return data.map(answerJson);
	if (!isFields(data)) return data;
	const written = Object.fromEntries(
		Object.entries(data).map(([name, value]) => [name, answerJson(value)]),
	);
	if (data["kind"] === "neglected" && data["overdue"] === false) {
		const { overdue: _overdue, ...state } = written;
		return state;
	}
	if (!isItem(data)) return written;
	const unread = unreadOf(data);
	const { related } = data as Partial<KnownItem>;
	return {
		...written,
		// Which items they are, and nothing read of them.
		...(related === undefined ? {} : { related: related.map(gitHubItemUrl) }),
		url: gitHubItemUrl(data),
		...(unread.length === 0 ? {} : { unread }),
	};
}

function isFields(value: unknown): value is Fields {
	return isRecord(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function isItem(data: Fields): data is Fields & GitHubItem {
	return (
		typeof data["owner"] === "string" &&
		typeof data["repository"] === "string" &&
		typeof data["number"] === "number" &&
		isOneOf(GITHUB_ITEM_KINDS, data["kind"])
	);
}

/** What is not read of an item, a pull request's own part as `pull.base`. */
function unreadOf(item: Fields & GitHubItem): readonly string[] {
	// One of an Issue's blockers: its name and state are all that is asked.
	if (item["state"] !== undefined && item["boards"] === undefined) return [];
	const { pull } = item;
	return [
		...absent(item, ITEM_FIELDS).filter(
			(name) => (ONLY_OF[name] ?? item.kind) === item.kind,
		),
		...(isFields(pull)
			? absent(pull, PULL_FIELDS).map((name) => `pull.${name}`)
			: []),
	];
}

function absent(
	from: Fields,
	fields: Readonly<Record<string, WhenAbsent>>,
): readonly string[] {
	return Object.keys(fields).filter(
		(name) => fields[name] === "unread" && from[name] === undefined,
	);
}
