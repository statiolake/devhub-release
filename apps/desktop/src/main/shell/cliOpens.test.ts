/**
 * What `devhub` opens (`cliOpens.ts`), over real folders. The rule itself is
 * `cli/route.test.ts`'s, the way back's `cli/waitReturn.test.ts`'s, the panes'
 * `pane/*.test.ts`'s.
 */

import { putInNewTab } from "../../model/layoutTree.js";
import { openPage, newPage } from "../../model/workspacePages.js";
import type { PageKind, PageOf } from "../../model/page.js";
import type { PageWait } from "../pane/pageWaits.js";
import { anOutcome } from "./operations.testKit.js";
import { inTurn, turnsOver, type Turns } from "../../model/inTurn.js";
import { Questions } from "../questions/questions.js";
import { askTrust } from "./trustSheet.js";
import { codex } from "../../model/agents.testKit.js";
import {
	anAgentId,
	aWorkspaceId,
	aNumberedPageId,
	aPaneId,
	aPtyId,
} from "../../model/ids.testKit.js";
import {
	type AgentId,
	type WorkspaceId,
	type PaneId,
} from "../../model/ids.js";
import { Refusal } from "../../model/refusal.js";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorOpenWire } from "../../ipc/editor.js";
import type { LinkTarget } from "../../ipc/links.js";
import { agentSurfaceKey, pageSurfaceKey } from "../../ipc/terminal.js";
import { TERMINAL_SURFACE_CALLS } from "../../ipc/terminalSurface.js";
import type { NavigationSelection } from "../../model/appModel.js";
import type { NavigationContext } from "../../model/navigationContext.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import type { PageEntry, PaneProgram, PaneWhat } from "../pane/ports.js";
import { runtimeById } from "../runtime/registry.js";
import {
	answerTerminalLinks,
	CliOpens,
	type CliOpensPorts,
} from "./cliOpens.js";
import { checkLinkedFile } from "./fileGone.js";
import { quietNotices } from "./notices.testKit.js";
import { machineOfHost, THIS_MACHINE } from "../../model/machineId.js";
import { heardIpc } from "../pageIpc.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const AGENT = anAgentId("550e8400-e29b-41d4-a716-4466554400b1");
const TTY = "/dev/ttys001";
const PAGE = aNumberedPageId(1);
const OTHER_PAGE = aNumberedPageId(2);

let root: string;
let app: string;
let scratch: string;
let file: string;
beforeEach(() => {
	root = makeTempDir("cli-opens-");
	app = join(root, "app");
	scratch = join(root, "scratch");
	mkdirSync(join(app, "src"), { recursive: true });
	mkdirSync(scratch);
	file = join(app, "src", "main.ts");
	writeFileSync(file, "one\n");
});
const program = (
	cwd: string,
	more: Partial<PaneProgram> = {},
): PaneProgram => ({
	command: "zsh",
	argv: undefined,
	title: "",
	cwd,
	tty: TTY,
	running: undefined,
	...more,
});

/** A terminal of the Workspace's, in the pane. */
interface Terminal {
	readonly workspaceId: WorkspaceId;
	readonly paneId: PaneId;
	entry: PageEntry & { readonly page: PageOf<"terminal"> };
}

/** What a tree with these terminals answers of them. */
const holding = (terminals: readonly Terminal[]) => {
	const found = (
		workspaceId: WorkspaceId,
		kind: PageKind,
		is: (entry: PageEntry) => boolean,
	) =>
		terminals.find(
			(one) =>
				one.workspaceId === workspaceId && kind === "terminal" && is(one.entry),
		);
	return {
		has: async (...asked: Parameters<typeof found>) =>
			found(...asked) !== undefined,
		holder: async (...asked: Parameters<typeof found>) =>
			found(...asked)?.paneId,
	};
};

function world(ports: Partial<CliOpensPorts> = {}) {
	const model = scratchModel(scratch);
	const workspace = localWorkspace(app);
	model.addWorkspace(workspace);
	const terminals: Terminal[] = [];
	const pushed: { onto: string; what: PaneWhat }[] = [];
	const shown: { workspaceId: WorkspaceId; focus: boolean; asker?: string }[] =
		[];
	const edited: {
		workspaceId: WorkspaceId;
		open: EditorOpenWire;
		marker?: PageWait;
	}[] = [];
	const folders: string[] = [];
	const links: { url: string; target: LinkTarget | undefined }[] = [];
	const told: { agentId: AgentId; path: string; over: boolean }[] = [];
	const bringToFront = vi.fn();
	const quit = new AbortController();
	const questions = new Questions({
		window: () => {
			throw new Error("a question of trust is drawn on its sheet");
		},
	});
	const opens = new CliOpens({
		model: () => model,
		questions,
		quit: () => quit.signal,
		trusted: async () => false,
		notices: quietNotices(),
		layout: () => ({
			busy: () => false,
			settled: async () => undefined,
			...holding(terminals),
			pages: (workspaceId) => model.pages(workspaceId),
			push: async (workspaceId, onto, what) => {
				pushed.push({ onto, what });
				const { now, paneId } = openPage(
					model.pages(workspaceId),
					newPage({ kind: "editor" }),
					{ kind: "over", paneId: onto },
				);
				model.setPages(workspaceId, now);
				return paneId;
			},
		}),
		editors: () => ({
			open: (workspaceId, open, marker) => {
				edited.push({
					workspaceId,
					open,
					...(marker === undefined ? {} : { marker }),
				});
			},
		}),
		dispatch: async (intent) => {
			if (intent.kind === "select_context") model.selectContext(intent.context);
			return anOutcome;
		},
		bringToFront,
		openFolder: async (location) => {
			folders.push(location.path);
		},
		openLink: async (url, target) => {
			links.push({ url, target });
		},
		openFromConversation: async (agentId, path, _selection, over) => {
			told.push({ agentId, path, over: over === true });
		},
		checkLinked: (machine, path) =>
			checkLinkedFile(runtimeById(machine), path, "this Mac"),
		conversationFolders: () => [app],
		agentMachine: () => THIS_MACHINE,
		isOrchestratorAgent: () => false,
		showWorkspacePage: async (workspaceId, _page, { focus, asker }) => {
			shown.push({
				workspaceId,
				focus,
				...(asker === undefined ? {} : { asker }),
			});
			if (focus) model.selectContext({ kind: "workspace", workspaceId });
		},
		...ports,
	});
	const select = (context: NavigationContext) => {
		model.selectContext(context);
	};
	const selection = (): NavigationSelection => model.selection;
	const agent = () => {
		model.addAgent(workspace.id, AGENT, codex);
	};
	const terminal = (
		ran: PaneProgram,
		pageId = PAGE,
		pane = "pane-1",
		workspaceId = workspace.id,
	) => {
		const page: PageOf<"terminal"> = {
			id: pageId,
			content: { kind: "terminal", ptyId: aPtyId(`pty-${pane}`) },
		};
		const { pages, layout } = model.pages(workspaceId);
		const paneId = aPaneId(pane);
		model.setPages(workspaceId, {
			pages: { ...pages, [pageId]: page },
			layout: putInNewTab(layout, { id: paneId, pageId }, true),
		});
		terminals.push({
			workspaceId,
			paneId,
			entry: { page, label: "zsh", program: ran },
		});
	};
	return {
		model,
		workspace,
		opens,
		questions,
		quit,
		terminals,
		pushed,
		shown,
		edited,
		folders,
		links,
		told,
		bringToFront,
		select,
		selection,
		agent,
		terminal,
	};
}

const open = (path: string, more: object = {}) =>
	({ kind: "open", path, cwd: "/", ...more }) as const;

describe("`devhub <file>` where an Agent's start has the panes", () => {
	const OTHER_TTY = "/dev/ttys002";
	/** An Agent of the Workspace's starts, and waits for the person's trust. */
	function starting() {
		const turns: Turns<WorkspaceId> = new Map();
		const pushedInto: WorkspaceId[] = [];
		const at: ReturnType<typeof world> = world({
			layout: () => ({
				busy: (workspaceId) => turns.has(workspaceId),
				settled: (workspaceId) => turnsOver(turns, workspaceId),
				...holding(at.terminals),
				pages: (workspaceId) => at.model.pages(workspaceId),
				push: async (workspaceId, onto) => {
					pushedInto.push(workspaceId);
					return onto;
				},
			}),
		});
		at.agent();
		const unit = {
			kind: "folder",
			machine: THIS_MACHINE,
			path: app,
			reason: "not-a-repository",
		} as const;
		const asked = askTrust(at.questions, {
			asker: { kind: "agent", agentId: AGENT, name: "Fake" },
			items: [
				{
					kind: "unit",
					key: "folder",
					unit,
					folder: app,
					realFolder: app,
					ancestors: [],
				},
			],
		});
		void inTurn(turns, at.workspace.id, () => asked);
		const said: (string | undefined)[] = [];
		const command = new AbortController();
		const devhub = (path: string, tty?: string) =>
			at.opens.open(open(path, { tty }), THIS_MACHINE, {
				gone: command.signal,
				held: (why) => said.push(why),
			});
		const answer = () => {
			at.questions.answer(at.questions.standing()[0]!.id, { word: "trust" });
		};
		/** Another Workspace, with a terminal of its own. */
		const other = localWorkspace(join(root, "other"));
		mkdirSync(other.root);
		at.model.addWorkspace(other);
		at.terminal(
			program(other.root, { tty: OTHER_TTY }),
			OTHER_PAGE,
			"pane-other",
			other.id,
		);
		return { ...at, said, command, devhub, answer, other, pushedInto };
	}

	it("two commands wait for one answer, and both open after it", async () => {
		const { said, devhub, answer, edited } = starting();
		const opening = [devhub(file), devhub(join(app, "second.ts"))];
		await vi.waitFor(() => {
			expect(said).toHaveLength(2);
		});
		answer();
		await Promise.all(opening);
		expect(edited).toHaveLength(2);
	});

	it("says what it waits for, once, and opens after the answer", async () => {
		const { said, devhub, answer, edited } = starting();
		const opening = devhub(file);
		await vi.waitFor(() => {
			expect(said).toHaveLength(1);
		});
		expect(said[0]).toContain(file);
		expect(said[0]).toContain(`${app} を信頼するか`);
		expect(said[0]).toContain("Fake");
		expect(edited).toEqual([]);
		answer();
		// The answer was no: the file opens, and what that leaves out is said.
		expect((await opening).message).toContain("信頼されていない");
		expect(edited).toHaveLength(1);
		expect(said).toHaveLength(1);
	});

	it("opens nothing for a command that went away, whatever the answer", async () => {
		const { said, command, devhub, answer, edited, shown } = starting();
		const opening = devhub(file);
		opening.catch(() => undefined);
		await vi.waitFor(() => {
			expect(said).toHaveLength(1);
		});
		command.abort();
		await expect(opening).rejects.toThrow("取りやめられた");
		answer();
		await new Promise((later) => setTimeout(later, 0));
		expect([edited, shown]).toEqual([[], []]);
	});

	it("is refused, with nothing opened, when DevHub quits", async () => {
		const { said, quit, devhub, edited } = starting();
		const opening = devhub(file);
		opening.catch(() => undefined);
		await vi.waitFor(() => {
			expect(said).toHaveLength(1);
		});
		quit.abort();
		await expect(opening).rejects.toThrow(
			/DevHub が終了するため.*開くのをやめました/u,
		);
		expect(edited).toEqual([]);
	});

	it("holds one typed in a terminal of that Workspace, and none typed in another's", async () => {
		const { said, devhub, answer, terminal, workspace, other, pushedInto } =
			starting();
		terminal(program(app));
		// The other Workspace's terminal: at once, with nobody answering.
		await devhub(file, OTHER_TTY);
		expect(pushedInto).toEqual([other.id]);
		expect(said).toEqual([]);

		const here = devhub(file, TTY);
		await vi.waitFor(() => {
			expect(said).toHaveLength(1);
		});
		expect(pushedInto).toEqual([other.id]);
		answer();
		await here;
		expect(pushedInto).toEqual([other.id, workspace.id]);
	});

	it("holds none for a file of another Workspace, typed outside DevHub", async () => {
		const { said, devhub, other, edited } = starting();
		const note = join(other.root, "note.md");
		writeFileSync(note, "");
		await devhub(note, "/dev/ttys009");
		expect(edited.map((one) => one.workspaceId)).toEqual([other.id]);
		expect(said).toEqual([]);
	});
});

describe("`devhub <path>`", () => {
	it("opens a folder as a Workspace, and refuses a position or a wait on one", async () => {
		const { opens, folders, bringToFront } = world();
		expect(await opens.open(open(app), THIS_MACHINE)).toEqual({
			message: `${app} を DevHub で開きました。`,
		});
		expect(folders).toEqual([app]);
		expect(bringToFront).toHaveBeenCalledTimes(1);
		await expect(
			opens.open(open(app, { position: { line: 1, column: 1 } }), THIS_MACHINE),
		).rejects.toThrow("行と列はファイルに付けてください");
		await expect(
			opens.open(
				open(app, { waitMarkerPath: join(root, "marker") }),
				THIS_MACHINE,
			),
		).rejects.toThrow("ファイルを渡してください");
		expect(folders).toEqual([app]);
	});

	it("puts a file in the Editor of the Workspace that contains it, in front, and says where and why", async () => {
		const { opens, workspace, shown, edited, bringToFront } = world();
		const { message } = await opens.open(
			open(file, { position: { line: 3, column: 5 } }),
			THIS_MACHINE,
		);
		expect(shown).toEqual([{ workspaceId: workspace.id, focus: true }]);
		expect(edited).toEqual([
			{
				workspaceId: workspace.id,
				open: { path: file, line: 3, column: 5, wait: false },
			},
		]);
		expect(bringToFront).toHaveBeenCalledTimes(1);
		expect(message).toContain(`${app} のワークスペースのエディタ`);
		expect(message).toContain("それを含む開いたワークスペースです。");
	});

	it("puts one no open Workspace contains in Scratch's", async () => {
		const { opens, model, edited } = world();
		const outside = join(root, "note.md");
		writeFileSync(outside, "");
		const { message } = await opens.open(open(outside), THIS_MACHINE);
		expect(edited).toEqual([
			{
				workspaceId: model.scratchWorkspaceId,
				open: { path: outside, wait: false },
			},
		]);
		expect(message).toContain(`Scratch (${scratch})`);
	});

	it("run by an Agent goes beside it and takes neither the keys nor the front, unless someone waits on the edit", async () => {
		const { opens, workspace, agent, select, shown, edited, bringToFront } =
			world();
		agent();
		select({ kind: "agent", agentId: AGENT });
		const origin = `local\t${workspace.id}\t${AGENT}`;
		await opens.open(open(file, { origin }), THIS_MACHINE);
		expect(shown).toEqual([
			{ workspaceId: workspace.id, focus: false, asker: AGENT },
		]);
		expect(edited[0]!.open).toEqual({ path: file, wait: false, focus: false });
		expect(bringToFront).not.toHaveBeenCalled();

		// Another machine cannot name it, nor open as if from its pane.
		await expect(
			opens.open(open(file, { origin }), machineOfHost("box")),
		).rejects.toThrow(/届いた経路/u);
		expect(edited).toHaveLength(1);

		const waitMarkerPath = join(root, "marker");
		await opens.open(open(file, { origin, waitMarkerPath }), THIS_MACHINE);
		expect(shown[1]).toMatchObject({ focus: true });
		expect(edited[1]).toMatchObject({
			open: { wait: true },
			marker: { marker: waitMarkerPath, machine: THIS_MACHINE },
		});
		expect(bringToFront).toHaveBeenCalledTimes(1);
	});
});

describe("asked for in one of DevHub's terminals", () => {
	it("a file opens over that terminal, and the command waits until its pane is gone", async () => {
		const { opens, workspace, terminal, pushed, edited } = world();
		terminal(program(app));
		const marker = join(root, "marker");
		writeFileSync(marker, "");

		expect(
			await opens.open(
				open(file, {
					tty: TTY,
					position: { line: 2, column: 1 },
					terminalMarkerPath: marker,
				}),
				THIS_MACHINE,
			),
		).toMatchObject({ waiting: true });

		expect(pushed).toEqual([
			{
				onto: "pane-1",
				what: {
					kind: "new",
					start: {
						kind: "editor",
						editor: { on: { kind: "file", path: file, line: 2, column: 1 } },
					},
				},
			},
		]);
		expect(edited).toEqual([]);
		expect(existsSync(marker)).toBe(true);
		opens.endPageWaits(workspace.id, undefined);
		await vi.waitFor(() => {
			expect(existsSync(marker)).toBe(false);
		});
	});

	it("`devhub` alone opens an empty Editor over it; anywhere else it only comes to the front", async () => {
		const { opens, terminal, pushed, selection, bringToFront } = world();
		terminal(program(app));
		const before = selection();

		expect(
			await opens.activate({ kind: "activate", tty: TTY }, THIS_MACHINE),
		).toEqual({ message: expect.stringContaining("空のエディタ") as unknown });
		expect(pushed).toEqual([
			{
				onto: "pane-1",
				what: {
					kind: "new",
					start: { kind: "editor", editor: { on: { kind: "new" } } },
				},
			},
		]);
		expect(bringToFront).not.toHaveBeenCalled();

		await opens.activate(
			{ kind: "activate", tty: "/dev/ttys009" },
			THIS_MACHINE,
		);
		expect(pushed).toHaveLength(1);
		expect(bringToFront).toHaveBeenCalledTimes(1);
		expect(selection()).toEqual(before);
	});
});

describe("a `--wait` that ended", () => {
	const waited = async () => {
		const made = world();
		const { opens, model, agent, select, workspace } = made;
		agent();
		select({ kind: "agent", agentId: AGENT });
		const marker = join(root, "marker");
		await opens.open(open(file, { waitMarkerPath: marker }), THIS_MACHINE);
		expect(model.selection.context).toEqual({
			kind: "workspace",
			workspaceId: workspace.id,
		});
		return { ...made, marker };
	};

	it("is waited for on the machine it was asked from", async () => {
		const { edited, marker } = await waited();
		expect(edited[0]?.marker).toEqual({ marker, machine: THIS_MACHINE });
	});

	it("goes back to where its open came from, once", async () => {
		const { opens, marker, selection } = await waited();
		expect(await opens.waitEnded({ marker, machine: THIS_MACHINE })).toContain(
			"元の場所に戻りました",
		);
		expect(selection().context).toEqual({ kind: "agent", agentId: AGENT });
		expect(await opens.waitEnded({ marker, machine: THIS_MACHINE })).toContain(
			"そのままです",
		);
	});

	it("leaves the person where they went meanwhile", async () => {
		const { opens, marker, model, select, selection } = await waited();
		const elsewhere = {
			kind: "workspace",
			workspaceId: model.scratchWorkspaceId,
		} as const;
		select(elsewhere);
		expect(await opens.waitEnded({ marker, machine: THIS_MACHINE })).toContain(
			"そのままです",
		);
		expect(selection().context).toEqual(elsewhere);
	});

	it("says so when what was selected before is gone", async () => {
		const { opens, marker, model, selection } = await waited();
		const here = selection();
		model.agentExited(AGENT);
		expect(await opens.waitEnded({ marker, machine: THIS_MACHINE })).toContain(
			"もうありません",
		);
		expect(selection()).toEqual(here);
	});
});

describe("a link in a terminal's output", () => {
	it("to a file is read from the terminal's folder, and opens by the rule or, for a glance, over the terminal", async () => {
		const { opens, workspace, terminal, edited, pushed } = world();
		terminal(program(join(app, "src")));
		const surface = pageSurfaceKey(PAGE);
		const link = {
			kind: "file",
			path: "main.ts",
			range: { line: 4, column: 2 },
		} as const;

		await opens.openTerminalLink(surface, link, false);
		expect(edited).toEqual([
			{
				workspaceId: workspace.id,
				open: { path: file, line: 4, column: 2, wait: false },
			},
		]);
		expect(pushed).toEqual([]);

		await opens.openTerminalLink(surface, link, true);
		expect(edited).toHaveLength(1);
		expect(pushed).toEqual([
			{
				onto: "pane-1",
				what: {
					kind: "new",
					start: {
						kind: "editor",
						editor: { on: { kind: "file", path: file, line: 4, column: 2 } },
					},
				},
			},
		]);
	});

	it("is the terminal's it was clicked in, not another's of the Workspace", async () => {
		const { opens, terminal, pushed } = world();
		const other = join(app, "src", "other");
		mkdirSync(other);
		writeFileSync(join(other, "main.ts"), "two\n");
		terminal(program(join(app, "src")));
		terminal(program(other), OTHER_PAGE, "pane-2");
		const second = pageSurfaceKey(OTHER_PAGE);

		expect(await opens.terminalFile(second, "main.ts")).toMatchObject({
			file: join(other, "main.ts"),
			surface: { paneId: "pane-2", cwd: other },
		});
		expect(
			await opens.terminalFile(pageSurfaceKey(PAGE), "main.ts"),
		).toMatchObject({ file, surface: { paneId: "pane-1" } });

		await opens.openTerminalLink(
			second,
			{ kind: "file", path: "main.ts" },
			true,
		);
		expect(pushed.map((one) => one.onto)).toEqual(["pane-2"]);
	});

	it("is no file when nothing is there, or its shell runs in a container", async () => {
		const { opens, terminal, terminals } = world();
		const surface = pageSurfaceKey(PAGE);
		terminal(program(app));
		expect(await opens.terminalFile(surface, "gone.ts")).toBeUndefined();
		await expect(
			opens.openTerminalLink(surface, { kind: "file", path: "gone.ts" }, false),
		).rejects.toThrow("gone.ts");
		expect(await opens.terminalFile(surface, "src/main.ts")).toMatchObject({
			file,
		});
		const [one] = terminals;
		one!.entry = { ...one!.entry, program: program(app, { container: true }) };
		expect(await opens.terminalFile(surface, "src/main.ts")).toBeUndefined();
	});

	it("in an Agent's terminal opens as one of its conversation", async () => {
		const { opens, agent, told, edited } = world();
		agent();
		await opens.openTerminalLink(
			agentSurfaceKey(AGENT),
			{ kind: "file", path: "src/main.ts" },
			true,
		);
		expect(told).toEqual([{ agentId: AGENT, path: file, over: true }]);
		expect(edited).toEqual([]);
	});

	it("to a web page opens as any link, or over the terminal in a browser view", async () => {
		const { opens, workspace, terminal, links, pushed } = world();
		terminal(program(app));
		const surface = pageSurfaceKey(PAGE);
		const url = "https://example.com/";
		await opens.openTerminalLink(surface, { kind: "url", url }, false);
		expect(links).toEqual([{ url, target: { workspaceId: workspace.id } }]);
		expect(pushed).toEqual([]);
		await opens.openTerminalLink(surface, { kind: "url", url }, true);
		expect(links).toHaveLength(1);
		expect(pushed).toEqual([
			{
				onto: "pane-1",
				what: { kind: "new", start: { kind: "browser", url } },
			},
		]);
		// Mail has no page to show over anything.
		await opens.openTerminalLink(
			surface,
			{ kind: "url", url: "mailto:alice@example.com" },
			true,
		);
		expect(links).toHaveLength(2);
	});

	it("to another app's scheme is refused by main, over the terminal or not", async () => {
		const { opens, terminal, links, pushed } = world();
		terminal(program(app));
		const surface = pageSurfaceKey(PAGE);
		for (const url of ["x-custom:run", "ftp://host/a", "file:///etc/passwd"])
			for (const over of [false, true])
				await expect(
					opens.openTerminalLink(surface, { kind: "url", url }, over),
				).rejects.toThrow(Refusal);
		expect(links).toEqual([]);
		expect(pushed).toEqual([]);
	});
});

describe("an Issue reference in a terminal's output", () => {
	it("is its Workspace's repository's, among the ones DevHub knows", async () => {
		const { opens, workspace, terminal } = world();
		terminal(program(app));
		const own = { owner: "alice", repository: "app" };
		const other = { owner: "alice", repository: "tools" };
		const heard = heardIpc();
		answerTerminalLinks(heard.ipc, opens, () => ({
			workspaces: [
				{ workspaceId: workspace.id, issueRepository: own },
				{ workspaceId: aWorkspaceId("another"), issueRepository: other },
			],
		}));
		const asked = (surface: string) =>
			heard.ask({}, TERMINAL_SURFACE_CALLS.terminalIssueContext, surface);
		expect(await asked(pageSurfaceKey(PAGE))).toEqual({
			current: own,
			known: [own, other],
		});
	});
});
