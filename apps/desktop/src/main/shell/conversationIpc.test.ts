import { afterEach, describe, expect, it } from "vitest";
import type { WebContents } from "electron";
import {
	CONVERSATION_CALLS,
	CONVERSATION_STREAM_CALLS,
	PHONE_CONVERSATION_CALLS,
	PHONE_EDIT_CALLS,
} from "../../ipc/conversation.js";
import {
	pendingId,
	type HeldReceipt,
	type PendingId,
	type PendingMessage,
	type RemovedPending,
	type SentMessage,
} from "../../model/conversation.js";
import type { AgentId } from "../../model/ids.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { Drafts } from "../drafts/drafts.js";
import { ConversationRegistry } from "../agent/conversation/registry.js";
import type { ConversationHandle } from "../agent/conversation/handle.js";
import type { PageIpc } from "../pageIpc.js";
import type { GuiConversations } from "./agentConversations.js";
import {
	answerConversations,
	type ConversationIpcOptions,
} from "./conversationIpc.js";
import { fakeOf } from "../../model/fake.testKit.js";
import type { NoticeBoard } from "./noticeBoard.js";

type Notice = Parameters<NoticeBoard["report"]>[0];

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1" as AgentId;

const scratch: string[] = [];
afterEach(() => {
	for (const each of scratch.splice(0)) removeScratchDir(each);
});

/** The window's document: what it was sent, and its lifecycle events, never fired. */
function fakePage() {
	const sent: unknown[][] = [];
	const page = {
		sent,
		send: (...args: unknown[]) => {
			sent.push(args);
		},
		isDestroyed: () => false,
		once: () => page,
		on: () => page,
	};
	return page;
}

function harness() {
	type Handler = (event: { sender: unknown }, ...args: unknown[]) => unknown;
	/** A door, and what is answered behind it. */
	const door = () => {
		const handlers = new Map<string, Handler>();
		const ipc = fakeOf<Pick<PageIpc, "handle" | "on">>("PageIpc", {
			handle: (channel: string, handler: Handler) => {
				handlers.set(channel, handler);
			},
		});
		return { handlers, ipc };
	};
	const pages = door();
	const phones = door();
	const page = fakePage();
	/** Each time the page's Retry reached the conversation. */
	const followedAgain: AgentId[] = [];
	const folder = makeScratchDir("conversation-ipc");
	scratch.push(folder);
	const owners = {
		agents: () => new Set([AGENT]),
		workspaces: () => new Set<string>(),
		sessionOf: () => undefined,
		startedOn: () => new Map(),
		holds: () => false,
		places: () => new Map(),
	};
	const { drafts } = Drafts.load(folder, owners);
	const draft = { kind: "agent", agentId: AGENT } as const;
	/** The draft a DevHub started now would find. */
	const kept = () => Drafts.load(folder, owners).drafts.get(draft);
	/** The page says what its field holds. */
	const typed = (words: string) => drafts.set(draft, words);
	/** The messages the conversation was given: it answers when the test does. */
	const sends: {
		readonly message: SentMessage;
		readonly hold: (receipt: HeldReceipt) => void;
		readonly refuse: (error: Error) => void;
	}[] = [];
	/** What `personSent` answers, one a message, while there is any. */
	const notices: string[] = [];
	/** What the person was told, and what was put back. */
	const told: Notice[] = [];
	const putBack: RemovedPending[] = [];
	const held = new Map<PendingId, PendingMessage>();
	/** What the conversation heard of held messages being changed, and by whom. */
	const edits: unknown[][] = [];
	const conversation = fakeOf<ConversationHandle>("ConversationHandle", {
		opened: true,
		startEditingPending: (...given) => {
			edits.push(["start", ...given]);
			return Promise.resolve();
		},
		stopEditingAll: (...given) => {
			edits.push(["stop all", ...given]);
		},
		removePending: (id: PendingId) =>
			Promise.resolve({ message: held.get(id)!, before: undefined }),
		putBackPending: (removed: RemovedPending) => {
			putBack.push(removed);
			return Promise.resolve();
		},
		send: (message: SentMessage) =>
			new Promise<HeldReceipt>((hold, refuse) => {
				sends.push({ message, hold, refuse });
			}),
		followAgain: () => {
			followedAgain.push(AGENT);
			return Promise.resolve();
		},
	});
	const conversations = fakeOf<GuiConversations>("GuiConversations", {
		registry: new ConversationRegistry(() => conversation),
		of: () => Promise.resolve(conversation),
		forPage: () => Promise.resolve(conversation),
	});
	/** The pages a port to the engine was asked for. */
	const ports: unknown[] = [];
	let replace = (): void => undefined;
	const unused = () => Promise.reject(new Error("not in this test"));
	const options: ConversationIpcOptions = {
		pageIpc: pages.ipc,
		phoneIpc: phones.ipc,
		conversations,
		drafts,
		notices: {
			report: (notice) => {
				told.push(notice);
				return told.length;
			},
		},
		cliOf: () => "claude",
		page: () => page as unknown as WebContents,
		restart: unused,
		profileChoices: () => {
			throw new Error("not in this test");
		},
		switchProfile: unused,
		resumeElsewhere: unused,
		answerApiAsk: unused,
		resolvePaths: unused,
		readEmbedFile: unused,
		embedSignature: unused,
		openFile: unused,
		cliDefaults: () => {
			throw new Error("not in this test");
		},
		setCliDefault: unused,
		personSent: () => notices.shift(),
		pagePorts: {
			portFor: (asking) => ports.push(asking),
			gone: () => undefined,
			onReplaced: (listener) => {
				replace = listener;
			},
		},
	};
	answerConversations(options);
	// What is thrown at once is refused all the same, as it is over IPC.
	const invokeFrom = async (
		sender: unknown,
		{ channel }: { readonly channel: string },
		...args: unknown[]
	) => pages.handlers.get(channel)!({ sender }, ...args);
	const invoke = (
		member: { readonly channel: string },
		...args: unknown[]
	): Promise<unknown> => invokeFrom(page, member, ...args);
	const invokeFromPhone = async (
		{ channel }: { readonly channel: string },
		...args: unknown[]
	) => phones.handlers.get(channel)!({ sender: null }, ...args);
	return {
		page,
		pages,
		phones,
		invokeFromPhone,
		invoke,
		invokeFrom,
		conversations,
		followedAgain,
		drafts,
		typed,
		kept,
		sends,
		notices,
		told,
		putBack,
		held,
		edits,
		ports,
		replace: () => replace(),
	};
}

describe("a page that attaches", () => {
	it("is given its port to the engine and the draft, and attaches again when the engine was replaced", async () => {
		const { page, invoke, ports, replace } = harness();
		expect(await invoke(CONVERSATION_STREAM_CALLS.attach, AGENT)).toEqual({
			port: 1,
			draft: "",
		});
		expect(ports).toEqual([page]);
		replace();
		expect(page.sent).toEqual([[CONVERSATION_STREAM_CALLS.restarted.channel]]);
	});
});

describe("a held message the window has open to change", () => {
	it("is the window's, which gives up its own and no phone's as it detaches", async () => {
		const { invoke, edits, conversations } = harness();
		conversations.registry.conversation(AGENT);
		const id = pendingId("p1");
		await invoke(CONVERSATION_CALLS.startEditingPending, AGENT, id);
		await invoke(CONVERSATION_STREAM_CALLS.detach, AGENT);
		expect(edits).toEqual([
			["start", id, "window"],
			["stop all", "window"],
		]);
	});
});

describe("which pages reach the conversations", () => {
	it("answers the window's document, and refuses any other page", async () => {
		const { page, invokeFrom, followedAgain } = harness();
		await invokeFrom(page, CONVERSATION_CALLS.followAgain, AGENT);
		for (const [member, ...args] of [
			[CONVERSATION_CALLS.followAgain, AGENT],
			[CONVERSATION_CALLS.interrupt, AGENT],
			[CONVERSATION_STREAM_CALLS.attach, AGENT],
		] as const)
			await expect(invokeFrom({}, member, ...args)).rejects.toThrow(
				/DevHub のウインドウ/,
			);
		expect(followedAgain).toEqual([AGENT]);
	});

	it("answers a phone behind a door of its own, all but the goal, the loop and what follows a conversation", () => {
		const { pages, phones } = harness();
		const channels = (family: object) =>
			Object.values(family as Record<string, { kind: string; channel: string }>)
				.filter(({ kind }) => kind === "call")
				.map(({ channel }) => channel);
		expect([...phones.handlers.keys()]).toEqual(
			channels(PHONE_CONVERSATION_CALLS),
		);
		expect([...pages.handlers.keys()].sort()).toEqual(
			[
				...channels(CONVERSATION_CALLS),
				...channels(CONVERSATION_STREAM_CALLS),
			].sort(),
		);
		expect(
			Object.keys(CONVERSATION_CALLS).filter(
				(name) =>
					!Object.hasOwn(PHONE_CONVERSATION_CALLS, name) &&
					!Object.hasOwn(PHONE_EDIT_CALLS, name),
			),
		).toEqual(["goal", "loop"]);
	});
});

describe("a waiting message removed", () => {
	const message = (words: Partial<PendingMessage>): PendingMessage => ({
		id: pendingId("held:1"),
		text: "",
		images: [],
		state: { kind: "waiting" },
		...words,
	});

	it("is told with its words and a button that puts it back", async () => {
		const { invoke, held, told, putBack } = harness();
		const removed = message({ text: "look at\n the tests" });
		held.set(removed.id, removed);
		await invoke(CONVERSATION_CALLS.removePending, AGENT, removed.id);
		expect(told).toHaveLength(1);
		expect(told[0]).toMatchObject({
			level: "info",
			detail: "「look at the tests」",
			actions: [{ label: "取り消す" }],
		});
		await told[0]!.actions![0]!.run();
		expect(putBack).toEqual([{ message: removed, before: undefined }]);
	});

	it("says nothing of DevHub's own, whose words are not the person's to lose", async () => {
		const { invoke, held, told } = harness();
		const removed = message({
			text: "go on",
			devhub: { origin: "injection" },
		});
		held.set(removed.id, removed);
		await invoke(CONVERSATION_CALLS.removePending, AGENT, removed.id);
		expect(told).toEqual([]);
	});
});

describe("the Agent pane's Retry", () => {
	it("reaches the conversation it names as following it again", async () => {
		const { page, invokeFrom, followedAgain } = harness();
		await expect(
			invokeFrom(page, CONVERSATION_CALLS.followAgain, AGENT),
		).resolves.toBeUndefined();
		expect(followedAgain).toEqual([AGENT]);
	});
});

describe("the person's message", () => {
	const turn = () => new Promise((resolve) => setImmediate(resolve));
	/** The message, and that it leaves its field empty. */
	const send = (id: string, text: string) =>
		[{ id: pendingId(id), text, images: [] }, { words: "" }] as const;

	it("is the draft's on disk until the conversation holds it, whatever the page says of its field", async () => {
		const { invoke, sends, kept, typed } = harness();
		typed("fix the bu");
		const answer = invoke(
			CONVERSATION_CALLS.send,
			AGENT,
			...send("held:1", "fix the build"),
		);
		// The page's field is empty at once, and it says so.
		typed("");
		await turn();
		expect(sends).toHaveLength(1);
		expect(kept()).toBe("fix the build");
		typed("and then");
		expect(kept()).toBe("fix the build\n\nand then");
		sends[0]!.hold({ revision: 7 });
		expect(await answer).toEqual({ revision: 7 });
		expect(kept()).toBe("and then");
	});

	it("that could not be held is the draft again, ahead of what was typed since, and the page is told why", async () => {
		const { invoke, sends, kept, typed } = harness();
		const answer = invoke(
			CONVERSATION_CALLS.send,
			AGENT,
			...send("held:1", "fix the build"),
		);
		typed("and then");
		const refused = expect(answer).rejects.toThrow("disk full");
		await turn();
		sends[0]!.refuse(new Error("disk full"));
		await refused;
		expect(kept()).toBe("fix the build\n\nand then");
	});

	it("on its way while a page attaches is not in the draft the page is given, unless it could not be held", async () => {
		const { invoke, sends } = harness();
		const attach = async () =>
			(
				(await invoke(CONVERSATION_STREAM_CALLS.attach, AGENT)) as {
					draft: string;
				}
			).draft;
		const first = invoke(
			CONVERSATION_CALLS.send,
			AGENT,
			...send("held:1", "one"),
		);
		await turn();
		const reloaded = attach();
		sends[0]!.hold({ revision: 1 });
		await first;
		expect(await reloaded).toBe("");
		const second = expect(
			invoke(CONVERSATION_CALLS.send, AGENT, ...send("held:2", "two")),
		).rejects.toThrow("disk full");
		await turn();
		const again = attach();
		sends[1]!.refuse(new Error("disk full"));
		await second;
		expect(await again).toBe("two");
	});

	it("goes with what is to be said before the person's words, said with the next one when it could not be held", async () => {
		const { invoke, sends, notices, kept } = harness();
		notices.push("(直接会話)");
		const first = expect(
			invoke(CONVERSATION_CALLS.send, AGENT, ...send("held:1", "one")),
		).rejects.toThrow("disk full");
		await turn();
		sends[0]!.refuse(new Error("disk full"));
		await first;
		// The draft is the person's words alone.
		expect(kept()).toBe("one");
		const second = invoke(
			CONVERSATION_CALLS.send,
			AGENT,
			...send("held:2", "two"),
		);
		await turn();
		sends[1]!.hold({ revision: 1 });
		await second;
		void invoke(CONVERSATION_CALLS.send, AGENT, ...send("held:3", "three"));
		await turn();
		expect(sends.map((each) => each.message.text)).toEqual([
			"(直接会話)\n\none",
			"(直接会話)\n\ntwo",
			"three",
		]);
	});
});
