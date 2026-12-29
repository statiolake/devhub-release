import { describe, it, expect } from "vitest";
import {
	workspaceDigest,
	isWorkspaceSessionName,
} from "../pty/tmux/legacySessions.js";
import { isRootMetadata, isMarked } from "./tmuxSessions.js";

describe("session naming", () => {
	it("is stable, bounded, and derived only from the root", () => {
		const root = "/workspaces/devhub-terminal-test";
		const digest = workspaceDigest(root);
		expect(digest).toHaveLength(64);
		expect(`ws-${digest.slice(0, 20)}`.length).toBeLessThanOrEqual(256);
		expect(`ws-${digest.slice(0, 32)}`.length).toBeLessThanOrEqual(256);
		// The same root is the same session on the next launch. That is what
		// makes a terminal findable again after a restart.
		expect(workspaceDigest(root)).toBe(digest);
		expect(isWorkspaceSessionName(`ws-${digest.slice(0, 20)}`, root)).toBe(
			true,
		);
		expect(isWorkspaceSessionName(`ws-${digest.slice(0, 32)}`, root)).toBe(
			true,
		);
		expect(isWorkspaceSessionName("ws-whatever", root)).toBe(false);
	});

	it("keeps root metadata bounded and unambiguous", () => {
		// A newline in a path is part of the path, not a record separator.
		const first = "/workspaces/a\nb";
		const second = "/workspaces/ab";
		expect(first).not.toBe(second);
		expect(isRootMetadata(first)).toBe(true);
		expect(isRootMetadata("hex:2f746d70")).toBe(false);
		expect(isRootMetadata("")).toBe(false);
		expect(isRootMetadata("relative/path")).toBe(false);
	});
});

describe("ownership", () => {
	it("owns an Agent session only when the whole marker tuple is its own", () => {
		const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
		const workspaceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
		const root = "/workspaces/project";
		const session = {
			name: `ag-${agentId}`,
			context: "agent",
			workspaceMark: workspaceId,
			root,
			agentMark: agentId,
		};
		expect(isMarked(session, "/workspaces")).toBe(true);
		// The name is the id. A session claiming to be this Agent under another
		// name is a session DevHub did not create.
		expect(isMarked({ ...session, name: "ag-other" }, "/workspaces")).toBe(
			false,
		);
		// An Agent context with no Agent id is a half-written marker, not an
		// Agent whose id happens to be missing.
		expect(isMarked({ ...session, agentMark: "none" }, "/workspaces")).toBe(
			false,
		);
		// A workspace terminal that has picked up an Agent id is not a terminal
		// DevHub wrote, so it is nobody's to touch.
		expect(
			isMarked(
				{
					name: `ws-${workspaceDigest(root).slice(0, 20)}`,
					context: "workspace",
					workspaceMark: workspaceId,
					root,
					agentMark: agentId,
				},
				"/workspaces",
			),
		).toBe(false);
	});

	it("never treats unknown metadata as owned", () => {
		const session = {
			name: "scratch",
			context: "other",
			workspaceMark: "secret",
			root: "/elsewhere/secret",
			agentMark: "none",
		};
		expect(isMarked(session, "/workspaces")).toBe(false);
	});

	it("requires the whole marker triple, not just a matching name", () => {
		const root = "/workspaces/project";
		const name = `ws-${workspaceDigest(root).slice(0, 20)}`;
		expect(
			isMarked(
				{
					name,
					context: "workspace",
					workspaceMark: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
					root,
					agentMark: "none",
				},
				"/workspaces",
			),
		).toBe(true);
		// The right name with a workspace id that is not an id is not ownership.
		expect(
			isMarked(
				{
					name,
					context: "workspace",
					workspaceMark: "not-a-uuid",
					root,
					agentMark: "none",
				},
				"/workspaces",
			),
		).toBe(false);
		// A scratch session rooted somewhere other than this launch's home is
		// another DevHub's, or another user's.
		expect(
			isMarked(
				{
					name: "scratch",
					context: "global",
					workspaceMark: "global",
					root: "/elsewhere",
					agentMark: "none",
				},
				"/workspaces",
			),
		).toBe(false);
	});
});
