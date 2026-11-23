/**
 * Whether an open task may no longer match reality (`docs/orchestrator.md`,
 * "May be stale"), worked out by DevHub itself from what it already reads —
 * the GitHub poll's items and the agents' Workspace pull requests — with no
 * tokens spent:
 *
 * - **a linked pull request merged or closed**;
 * - **a linked Issue closed**.
 *
 * It only marks: the task is not changed, and no event is sent for it. The
 * board shows a quiet chip with the reasons, and the `task.obsolete` line
 * gives them to the orchestrator to complete, re-link or keep the task
 * (charter section 9).
 *
 * Pure: the facts come in, the reasons go out.
 */

import { itemLinkKey } from "./invariant.js";

/** Why a task may be stale. */
export interface StaleReason {
	readonly kind: "pr_merged" | "pr_closed" | "issue_closed";
	/** `acme/app#9`. */
	readonly ref: string;
	readonly url: string;
}

/** An item DevHub has read, by its URL. */
export interface StaleItem {
	readonly kind: "issue" | "pr";
	readonly state: "open" | "closed" | "merged";
	/** `acme/app#9`. */
	readonly ref: string;
}

/** Every reason a task with these links may be stale now, in link order. */
export function staleReasons(
	links: readonly string[],
	item: (urlKey: string) => StaleItem | undefined,
): StaleReason[] {
	const reasons: StaleReason[] = [];
	const seen = new Set<string>();
	for (const link of links) {
		const key = itemLinkKey(link);
		if (key === undefined || seen.has(key)) continue;
		seen.add(key);
		const read = item(key);
		if (read === undefined || read.state === "open") continue;
		reasons.push({
			kind:
				read.kind === "issue"
					? "issue_closed"
					: read.state === "merged"
						? "pr_merged"
						: "pr_closed",
			ref: read.ref,
			url: link.trim(),
		});
	}
	return reasons;
}

/** A reason in a line, as the board and the `task.obsolete` line say it. */
export function staleWords(reason: StaleReason): string {
	switch (reason.kind) {
		case "pr_merged":
			return `PR ${reason.ref} はマージ済み`;
		case "pr_closed":
			return `PR ${reason.ref} はクローズ済み`;
		case "issue_closed":
			return `Issue ${reason.ref} はクローズ済み`;
	}
}

/** A link that holds its task open: its item is open, or not read yet. */
export interface OpenLink {
	readonly state: "open" | "unknown";
	/** `acme/app#9`, when read. */
	readonly ref?: string;
	readonly kind?: "issue" | "pr";
	readonly url: string;
}

/**
 * The Issue / pull request links that keep a task from being done (`task
 * done`), in link order: each whose item is open, or whose state DevHub has
 * not read (it may be open). Links that are no GitHub item are not counted.
 */
export function openLinks(
	links: readonly string[],
	item: (urlKey: string) => StaleItem | undefined,
): OpenLink[] {
	const open: OpenLink[] = [];
	const seen = new Set<string>();
	for (const link of links) {
		const key = itemLinkKey(link);
		if (key === undefined || seen.has(key)) continue;
		seen.add(key);
		const read = item(key);
		if (read === undefined) open.push({ state: "unknown", url: link.trim() });
		else if (read.state === "open")
			open.push({
				state: "open",
				ref: read.ref,
				kind: read.kind,
				url: link.trim(),
			});
	}
	return open;
}

/** An open link in words, as the refused `task done` says it. */
export function openLinkWords(link: OpenLink): string {
	if (link.state === "unknown") return `${link.url} は状態がまだ読めていない`;
	return `${link.kind === "issue" ? "Issue" : "PR"} ${link.ref ?? link.url} が開いている`;
}
