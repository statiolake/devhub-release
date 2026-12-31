/**
 * What a page's links ask of main (`docs/browser.md`): the web, a file, and
 * the `devhub:` links (`model/devhubLink.ts`) whose answer is not in the
 * snapshot; and what a link's menu copies. Every other `devhub:` link goes
 * through `dispatch` (`select_context`, `reason: "explicit"`).
 */

import type { FilePlace } from "../model/editorFileAt.js";
import type { BoardRef, ClosedLink } from "../model/archive.js";
import { type BrowserOpener, isBrowserOpener } from "../model/fileOpeners.js";
import type { IssueReference, GitHubItemKind } from "../model/github.js";
import { SessionId, type WorkspaceId, type AgentId } from "../model/ids.js";
import {
	type EscalationNumber,
	isNumbered,
	type TaskNumber,
} from "../model/orchestrationNumbers.js";
import { spelledAsGitHub } from "../model/issueReferences.js";
import { call, family } from "./calls.js";
import type { CopyMaking } from "./clipboard.js";
import { filePlace } from "./conversation.js";
import {
	absolutePath,
	by,
	flag,
	listOf,
	kindsOf,
	optional,
	record,
	such,
	type Take,
	type Taken,
	takes,
	text,
	whole,
	workspace,
	agent,
	session,
} from "./takes.js";

const opener = by(isBrowserOpener, "a browser to open it in");

const linkTarget = such(
	record({
		workspaceId: optional(workspace),
		agentId: optional(agent),
		page: optional(workspace),
	}),
	(target) => Object.keys(target).length > 0,
	"a Workspace, an Agent or a region",
);

/**
 * Where a link came from, as its page knows it (`openLink`): the Workspace
 * it is about (a task's, a row's, a terminal's), the Agent it came from, the
 * Workspace whose region (its page host, its terminal, its Editor) it was
 * clicked in — at least one. Main resolves its Workspace from this
 * (`linkWorkspace` in `main/shell/linkRoute.ts`, `docs/browser.md`); the
 * Agent is shown beside it when it is open there.
 */
export type LinkTarget = Taken<typeof linkTarget>;

const numbered = <N extends number>() =>
	by((raw: unknown): raw is N => isNumbered(raw), "a number on the board");

const boardRef = kindsOf<BoardRef, "kind">("kind", {
	task: { number: numbered<TaskNumber>() },
	escalation: { number: numbered<EscalationNumber>() },
});

const reference: Take<IssueReference> = such(
	record({ owner: text, repository: text, number: whole }),
	(one) => spelledAsGitHub(one, one.number),
	"a number of a repository as GitHub spells them",
);

/**
 * What a mention-form reference (`#12`, `owner/repo#12`) is on GitHub: a
 * pull request, an Issue, no such number there (`none`), or not known now
 * (`unknown`: DevHub is not signed in to GitHub).
 */
export type ItemKindWire = GitHubItemKind | "none" | "unknown";

/** None of them reads who asked: a phone asks the most of them too. */
export const LINK_CALLS = family("links", {
	/**
	 * A link clicked: a web page in a Workspace's own browser — `target`'s,
	 * else the selected one's — and anything else, or with no Workspace to
	 * show it, in the system's handler (`docs/browser.md`). `where` is
	 * `"system"` for システムブラウザで開く (the web only, as
	 * `outsideLinks.ts` says); none is 内蔵ブラウザで開く, what a click does.
	 */
	openLink: call<
		(url: string, target?: LinkTarget, where?: BrowserOpener) => void
	>({
		heard: takes(
			["url", text],
			["target", optional(linkTarget)],
			["where", optional(opener)],
		),
	}),
	/**
	 * A link's menu's 内蔵ブラウザで開く / システムブラウザで開く on an HTML
	 * file on this Mac (`model/fileOpeners.ts`): `path` (absolute) in the
	 * browser of the Workspace `target` names (its Agent's; none: the
	 * Orchestrator row's), on screen, or handed to the system browser.
	 * Rejects, with the reason, for a file that is gone, not HTML, or not on
	 * this Mac.
	 */
	openFileInBrowser: call<
		(path: string, where: BrowserOpener, target: LinkTarget | undefined) => void
	>({
		heard: takes(
			["path", text],
			["where", opener],
			["target", optional(linkTarget)],
		),
		phone: "acts",
	}),
	/**
	 * Open `path` in the workbench of `workspaceId`, the open Workspace whose
	 * folder holds it, at `range` — as an explicit move (Back and Forward).
	 * Rejects, with the reason, when the file is gone or not in it.
	 */
	openLinkedFile: call<
		(
			workspaceId: WorkspaceId,
			path: string,
			range: FilePlace | undefined,
		) => void
	>({
		heard: takes(
			["workspaceId", workspace],
			["path", absolutePath],
			["range", optional(filePlace)],
		),
		phone: "acts",
	}),
	/**
	 * Open an absolute path on this Mac — a file in no open Workspace — in the
	 * Editor of the Orchestrator's Workspace, beside its Agent
	 * (`docs/orchestrator.md`). The folder is opened (unselected) first when no
	 * Workspace is the Orchestrator row's yet.
	 */
	openOrchestratorFile: call<(path: string, range?: FilePlace) => void>({
		heard: takes(["path", absolutePath], ["range", optional(filePlace)]),
		phone: "acts",
	}),
	/** The open Agent running `session` (`onlyNamed`), or `null`. */
	devhubSessionAgent: call<(sessionId: SessionId) => AgentId | null>({
		heard: takes(["session", session]),
		phone: "reads",
	}),
	/**
	 * `DevhubLinks.agentNow`, asked where `name` names no open Agent; `null`:
	 * none.
	 */
	devhubAgentNow: call<(name: string) => AgentId | null>({
		heard: takes(["name", text]),
		phone: "reads",
	}),
	/**
	 * Task or escalation `id`, closed: what a link to it shows instead of
	 * nothing. `null`: it is open, or there never was one.
	 */
	devhubClosed: call<(ref: BoardRef) => ClosedLink | null>({
		heard: takes(["ref", boardRef]),
		phone: "reads",
	}),
	/**
	 * What each of `items` is, in order (`shell/conversation/itemKinds.ts`).
	 * Rejects, with GitHub's reason, when GitHub refused other than with "no such
	 * number".
	 */
	resolveItemKinds: call<
		(items: readonly IssueReference[]) => readonly ItemKindWire[]
	>({ heard: takes(["items", listOf(reference)]), phone: "reads" }),
	/**
	 * Copy Link / Copy Markdown Link, of a row's menu and of a `devhub:` chip's
	 * (`shell/conversation/linkMenu.ts`): the link canonical, or as Markdown with
	 * the place's name, which main knows. What `copy_link` does for the
	 * selection.
	 */
	copyDevhubLink: call<(link: string, markdown: boolean) => void>({
		heard: takes(["link", text], ["markdown", flag]),
	}),
	/**
	 * A link's menu's Copy Link or Copy Path on a URL, a file path or a
	 * picture's: `text` on this Mac's clipboard as it is, and the same short
	 * notice.
	 */
	copyText: call<(text: CopyMaking<string>) => void, [text: string]>({
		heard: takes(["text", text]),
	}),
});
