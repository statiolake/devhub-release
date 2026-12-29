/**
 * The keeper of the person's unsent words (`docs/drafts.md`): what is typed
 * into any field of DevHub that is meant for somebody, until it is sent.
 *
 * One text for each thing words can be for (`DraftFor`), held by main and
 * kept in `unsent.json` beside `state.json`, so it outlives another tab shown
 * in the field's place, a page let go and a restart of DevHub. The field is
 * the only author: it reports its words as they change (`useDraftReport`,
 * debounced there), and main keeps the last report.
 *
 * The phone's page can be out of touch for a while, and what it says then
 * comes late. So it says with its words the draft they began from, and they
 * are taken only while that is still the draft (`set`): words from the phone
 * never replace what was typed on the desktop since. The phone keeps its own
 * and says so (`web/bridge.ts`).
 *
 * A field takes words before it was told what main has: the answer can wait for
 * a conversation to be read, or never come. What is typed until then is told
 * as such (`begin`), and is kept after what main has, never in its place.
 *
 * What the person sends to an Agent leaves the field, and so the page's
 * report, at once. It stays in the draft's record on disk until the Agent's
 * conversation holds the message on disk itself (`sending`, then `kept` or
 * `notKept`), as the message it is, by its id, apart from what the field still
 * holds: one write. So whenever DevHub is killed its words are in one place:
 * read back, a message the conversation holds is no draft, and one it does not
 * is the draft's words again (`load`). A page that attaches meanwhile is told its draft once that is settled,
 * so it is given no words that are about to be a message, and misses none that
 * will not be.
 *
 * A draft lives as long as what it is for (`there`): a report for what is
 * gone is dropped, and a draft goes with it. What is written to an Agent is for
 * its conversation, which outlives it: closed, the Agent leaves its drafts to
 * the CLI's session, and the Agent that goes on with that has them
 * (`follow`, `reopened`). A closed Workspace leaves its group's to its folder. What the board's drafts are for is
 * the board's to know: those of a task that ended are taken out (`endOf`) and
 * said to the person (`leftUnsent.ts`).
 *
 * The pictures attached to it are kept with it (`draftPictures.ts`): the
 * draft says which, and their bytes are files of their own, not written again
 * with every pause in typing. The page says of each that it was attached or
 * taken away, never which there are: two pages of one draft take nothing from
 * each other.
 */

import { HoldCounts } from "../holdCounts.js";
import { sameJson } from "../../model/jsonValue.js";
import { named } from "../../model/cutText.js";
import { type LeaveOut, eachRead } from "../storage/jsonFile.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { isRecord } from "../../model/record.js";
import type { EscalationId } from "../../model/orchestrationIds.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { namingFile } from "../storage/namedFiles.js";
import { existsSync } from "node:fs";
import { removeFile } from "../../model/atomicFile.js";
import { join } from "node:path";
import {
	pendingId,
	type SentImage,
	type PendingId,
	type RequestId,
} from "../../model/conversation.js";
import {
	keyedDraft,
	draftIn,
	draftKey,
	draftOf,
	draftPartOf,
	isBoardDraft,
	type BoardDraft,
	type BoardDraftFor,
	type DraftFor,
	type DraftLeft,
	type DraftPart,
	type DraftPicture,
	type Unsent,
	type CliSession,
	draftFor,
	saysNothing,
} from "../../model/draft.js";
import {
	AgentRecords,
	RecordRefused,
	type AgentRecordsKind,
	type KeptIds,
} from "../agent/conversation/agentRecords.js";
import {
	contentOf,
	DraftPictures,
	keptPicture,
	type KeptPicture,
} from "./draftPictures.js";
import { eachFieldsOwn } from "./oldRequestDrafts.js";

/** The drafts, and the folder of the pictures attached to them (`docs/state-files.md`). */
export const UNSENT_FILE = "unsent.json";
export const UNSENT_PICTURES = "unsent-pictures";

function textOf(words: unknown, id: string): string {
	if (typeof words !== "string")
		throw new RecordRefused(`the draft of ${id} is not text`);
	return words;
}

/** A draft as main holds it. */
interface Held {
	readonly words: string;
	readonly pictures: readonly KeptPicture[];
}

const NOTHING: Held = { words: "", pictures: [] };

/** What went in a message that its conversation has not said it holds. */
interface Sent extends Held {
	readonly id: PendingId;
}

/** A draft with a picture, or with messages on their way. */
interface WholeRecord extends Held {
	/** Oldest first; none of it in `words` or `pictures`. */
	readonly sent?: readonly Sent[];
}

/** As the file has it: its words alone, where there is nothing else. */
type Recorded = string | WholeRecord;

const wholeOf = (record: Recorded): WholeRecord =>
	typeof record === "string" ? { words: record, pictures: [] } : record;

/** All of a draft's, what is on its way ahead of the rest. */
const heldIn = (record: Recorded | undefined): Held => {
	if (record === undefined) return NOTHING;
	const { sent = [], words, pictures } = wholeOf(record);
	return together([...sent, { words, pictures }]);
};

const recordOf = (
	{ words, pictures }: Held,
	sent: readonly Sent[] = [],
): Recorded | undefined =>
	sent.length > 0
		? { words, pictures, sent }
		: pictures.length > 0
			? { words, pictures }
			: words === ""
				? undefined
				: words;

/** Drafts in one field, the earlier ones first. */
const together = (all: readonly Held[]): Held => ({
	words: draftOf(all.map((one) => one.words)),
	pictures: all.flatMap((one) => one.pictures),
});

const UNSENT: AgentRecordsKind<Recorded, string> = {
	id: (key) => key,
	key: "words",
	called: "送っていない下書き",
	lost: "送っていない下書きは空から始めます",
	before: eachFieldsOwn,
	decode: (words, key, leaveOut) => {
		read(key);
		if (!isRecord(words)) return textOf(words, key);
		const { sent } = words as { readonly sent?: unknown };
		if (sent === undefined) return heldOf(words, key, leaveOut);
		if (!Array.isArray(sent))
			throw new RecordRefused(`the messages of ${key} are not a list`);
		return {
			...heldOf(words, key, leaveOut),
			sent: eachRead(
				sent as unknown[],
				leaveOut,
				() => `送信の途中だったメッセージ（${named(key)}）`,
				(one) => ({
					...heldOf(one, key, leaveOut),
					id: pendingId(
						textOf((one as { readonly id?: unknown } | null)?.id, key),
					),
				}),
			),
		};
	},
};

function heldOf(value: unknown, key: string, leaveOut: LeaveOut): Held {
	const { words, pictures } = (value ?? {}) as Partial<
		Record<keyof Held, unknown>
	>;
	if (!Array.isArray(pictures))
		throw new RecordRefused(`the pictures of ${key} are not a list`);
	return {
		words: textOf(words, key),
		pictures: eachRead(
			pictures as unknown[],
			leaveOut,
			() => `下書きに付けた画像（${named(key)}）`,
			(one) => {
				const picture = keptPicture(one);
				if (picture === undefined)
					throw new RecordRefused(`a picture of ${key} is not one`);
				return picture;
			},
		),
	};
}

/** What the draft under `key` in the file is for. */
function read(key: string): DraftFor {
	const of = keyedDraft(key);
	if (of === undefined)
		throw new RecordRefused(`${key} is nothing a draft is for`);
	return of;
}

/**
 * The files drafts were in before there was one keeper of them, each with what
 * an id in it was for. One that is there is read once, its words moved, and
 * removed.
 */
const BEFORE: readonly {
	readonly file: string;
	readonly lost: string;
	readonly kind: "agent" | "group";
	/** What the drafts were kept by, in what they were for. */
	readonly by: "agentId" | "workspaceId";
}[] = [
	{
		file: "drafts.json",
		lost: "エージェントの未送信の下書きは空から始めます",
		kind: "agent",
		by: "agentId",
	},
	{
		file: "group-drafts.json",
		lost: "ワークスペースのグループチャットの未送信の下書きは空から始めます",
		kind: "group",
		by: "workspaceId",
	},
];

/** Whose drafts are kept now. */
export interface DraftOwners {
	readonly agents: () => KeptIds;
	readonly workspaces: () => KeptIds<WorkspaceId>;
	/** The session the Agent runs, as far as it is known. */
	readonly sessionOf: (agentId: AgentId) => CliSession | undefined;
	/** The Agents there are that were started on a session, by id. */
	readonly startedOn: () => ReadonlyMap<AgentId, CliSession>;
	/** Whether the Agent's conversation holds the message on disk, as DevHub starts. */
	readonly holds: (agentId: AgentId, message: PendingId) => boolean;
	/** Where each open Workspace is (`locationKey`), by id. */
	readonly places: () => ReadonlyMap<WorkspaceId, string>;
}

/**
 * How many drafts of what was closed are kept: those closed last. DevHub is not
 * told when a CLI deletes a conversation of its own, or when a folder is deleted.
 */
export const CLOSED_DRAFTS_KEPT = 500;

/** Which drafts are of something that is there. */
function there(owners: DraftOwners): KeptIds<string> {
	const agents = owners.agents();
	const workspaces = owners.workspaces();
	return {
		has: (key) => {
			const of = read(key);
			if ("agentId" in of) return agents.has(of.agentId);
			if ("workspaceId" in of) return workspaces.has(of.workspaceId);
			return true;
		},
	};
}

/** A draft while messages of its field are on their way. */
interface Leaving {
	/** What went in them, oldest first. */
	readonly sent: Map<PendingId, Held>;
	/** What the page last said of its fields, theirs not in it. */
	fields: Held;
	/** What was typed into a field that waits to be told them (`Drafts.begin`): after them. */
	begun?: { readonly field: string; readonly words: string };
	readonly settled: Promise<void>;
	readonly settle: () => void;
}

export class Drafts {
	readonly #records: AgentRecords<Recorded, string>;
	readonly #pictures: DraftPictures;
	readonly #leaving = new Map<string, Leaving>();
	/** By draft, the field that began last before it was told what there was, and that. */
	readonly #begun = new Map<
		string,
		{ readonly field: string; readonly had: string }
	>();
	/** By Agent whose conversation is read, the requests open in it (`asks`). */
	readonly #asked = new Map<AgentId, ReadonlySet<RequestId>>();
	/** The messages of this run that their conversations hold or held: said again by a phone, they are no draft. */
	readonly #kept = new Set<PendingId>();
	#changed: (of: DraftFor) => void = () => undefined;
	#picturesWent: (of: DraftFor) => void = () => undefined;
	#pictureLost: (label: string, error: unknown) => void = () => undefined;
	/** By draft, the one a phone's last message left, and what was left of it. */
	readonly #left = new Map<
		string,
		{ readonly from: string; readonly words: string }
	>();
	/** The board's drafts whose words are being given to whom they are for (`carried`), and by how many. */
	readonly #carried = new HoldCounts<string>();
	readonly #owners: DraftOwners;
	/** The session each Agent was started on or was being closed on. */
	readonly #sessions = new Map<AgentId, CliSession>();
	/** Where each Workspace of this run is or was. */
	readonly #places = new Map<WorkspaceId, string>();
	/** The Agents started on a session that were there already; undefined: none was looked for. */
	#seen: Set<AgentId> | undefined;

	private constructor(
		records: AgentRecords<Recorded, string>,
		pictures: DraftPictures,
		owners: DraftOwners,
	) {
		this.#records = records;
		this.#pictures = pictures;
		this.#owners = owners;
		pictures.setAside(this.#all());
		this.#sweep();
	}

	/**
	 * The drafts in `folder`, none when there is no file yet. A file that does
	 * not read as drafts is moved aside to `<file>.corrupt` and its drafts start
	 * empty; `refused` says so, for the caller to tell the person.
	 */
	static load(
		folder: string,
		owners: DraftOwners,
	): { readonly drafts: Drafts; readonly refused: readonly FileSaid[] } {
		const { records, refused } = AgentRecords.load(
			join(folder, UNSENT_FILE),
			UNSENT,
			() => there(owners),
		);
		// What was on its way when DevHub ended is a message, if it got there.
		for (const key of records.ids()) {
			const record = records.get(key);
			const of = read(key);
			if (record === undefined || !("agentId" in of)) continue;
			const { sent, ...fields } = wholeOf(record);
			if (sent === undefined) continue;
			const back = sent.filter((one) => !owners.holds(of.agentId, one.id));
			records.set(key, recordOf(together([...back, fields])));
		}
		const all = [refused];
		for (const { file, lost, kind, by } of BEFORE) {
			const path = join(folder, file);
			if (!existsSync(path)) continue;
			const before = AgentRecords.load(
				path,
				{
					id: (written) => draftFor({ kind, [by]: written }) && written,
					key: "drafts",
					called: UNSENT.called,
					lost,
					decode: textOf,
				},
				() => ({ has: () => true }),
			);
			all.push(before.refused);
			for (const id of before.records.ids()) {
				const of = draftFor({ kind, [by]: id });
				if (of !== undefined) records.set(draftKey(of), before.records.get(id));
			}
			removeFile(path);
		}
		return {
			drafts: new Drafts(
				records,
				new DraftPictures(
					join(folder, UNSENT_PICTURES),
					namingFile(join(folder, UNSENT_FILE), refused),
				),
				owners,
			),
			refused: all.filter((one) => one !== undefined),
		};
	}

	/** The Agent is being closed on `session`: what is written to it goes on with that. */
	closing(agentId: AgentId, session: CliSession): void {
		this.#sessions.set(agentId, session);
	}

	/**
	 * The Agent goes on with `session` now: what was written there when it was
	 * closed, which is the Agent's from here, ahead of what is written to it.
	 * Answers what came to its composer.
	 */
	reopened(agentId: AgentId, session: CliSession): Unsent {
		let composer = NOTHING;
		for (const key of this.#records.ids()) {
			const of = read(key);
			if (!isOfSession(of, session)) continue;
			const left = heldIn(this.#records.get(key));
			const part = JSON.parse(of.part) as DraftPart;
			const its = draftIn(agentId, part);
			if (part.kind === "agent") composer = left;
			this.#ahead(its, left);
			this.#records.set(key, undefined);
		}
		return this.#given({ kind: "agent", agentId }, composer);
	}

	/** The CLI has the conversation no more: nor is there anything to say in it. */
	conversationGone(session: CliSession): void {
		for (const key of this.#records.ids())
			if (isOfSession(read(key), session)) this.#records.set(key, undefined);
		this.#sweep();
	}

	/** Hear of every draft that changes, from now on. */
	onChanged(changed: (of: DraftFor) => void): void {
		this.#changed = changed;
	}

	/** Hear of each whose pictures a message took along, from now on. */
	onPicturesWent(went: (of: DraftFor) => void): void {
		this.#picturesWent = went;
	}

	/** Hear of each picture that could not be read back, from now on: it is attached no more. */
	onPictureLost(lost: (label: string, error: unknown) => void): void {
		this.#pictureLost = lost;
	}

	/**
	 * The escalations the person has an unsent answer for, on whichever page
	 * they wrote it: no command answers or closes one meanwhile.
	 */
	answering(): ReadonlySet<EscalationId> {
		return new Set(
			this.#records.ids().flatMap((key) => {
				const of = read(key);
				return of.kind === "escalation" ? [of.escalation] : [];
			}),
		);
	}

	/**
	 * The Agents something is written to, a request's answer aside: that ends
	 * with the program that asked, whose waiting a close asks about.
	 */
	agentsWritten(): ReadonlySet<AgentId> {
		return new Set(
			this.#records.ids().flatMap((key) => {
				const of = read(key);
				return "agentId" in of && !("request" in of) ? [of.agentId] : [];
			}),
		);
	}

	/** The Orchestrator's board's. */
	board(): readonly BoardDraft[] {
		return this.#records.ids().flatMap((key) => {
			const of = read(key);
			return isBoardDraft(of)
				? [{ of, ...this.#given(of, this.#fieldsOf(key)) }]
				: [];
		});
	}

	/**
	 * `act` gives the person's words to whom the board's draft of `its` is for,
	 * and is what it answers. The draft ends once it did, but for what was
	 * written since; until then nothing else ends it (`endOf`): a task that ends
	 * by these very words leaves none unsent.
	 */
	async carried<T>(
		its: (of: BoardDraftFor) => boolean,
		act: () => T | Promise<T>,
	): Promise<T> {
		const going = this.#boardKeys(its).map(
			({ key, of }) => ({ key, of, had: this.#records.get(key) }) as const,
		);
		for (const { key } of going) this.#carried.hold(key);
		try {
			const answer = await act();
			for (const { key, had } of going)
				if (sameJson(this.#records.get(key), had)) this.#end(key);
			this.#sweep();
			return answer;
		} finally {
			for (const { key, of } of going) {
				this.#carried.letGo(key);
				this.#changed(of);
			}
		}
	}

	/** The board's drafts for what is `gone`, taken out: each is here once, for whoever tells the person. */
	endOf(gone: (of: BoardDraftFor) => boolean): readonly BoardDraft[] {
		const ended = this.#boardKeys(gone).filter(
			({ key }) => !this.#carried.has(key),
		);
		if (ended.length === 0) return [];
		const words = ended.map(({ key, of }) => {
			const fields = this.#fieldsOf(key);
			this.#end(key);
			return { of, ...this.#given(of, fields) };
		});
		this.#sweep();
		return words;
	}

	#boardKeys(
		which: (of: BoardDraftFor) => boolean,
	): readonly { readonly key: string; readonly of: BoardDraftFor }[] {
		return this.#records.ids().flatMap((key) => {
			const of = read(key);
			return isBoardDraft(of) && which(of) ? [{ key, of }] : [];
		});
	}

	#end(key: string): void {
		this.#records.set(key, undefined);
		this.#begun.delete(key);
	}

	/**
	 * The requests open in the Agent's conversation are `open` now; undefined:
	 * it is not read, or is being read again, which says nothing of them. What
	 * was written for another ends: it was answered, here or elsewhere, or
	 * withdrawn.
	 */
	asks(agentId: AgentId, open: readonly RequestId[] | undefined): void {
		if (open === undefined) {
			this.#asked.delete(agentId);
			return;
		}
		this.#asked.set(agentId, new Set(open));
		for (const key of this.#records.ids()) {
			const of = read(key);
			if ("agentId" in of && of.agentId === agentId && this.#requestOver(of))
				this.#end(key);
		}
	}

	/** It is for a request that is open no more: what is said of it is late. */
	#requestOver(of: DraftFor): boolean {
		return (
			"request" in of && this.#asked.get(of.agentId)?.has(of.request) === false
		);
	}

	/** The draft, without the words of a message on its way; empty: none. */
	get(of: DraftFor): string {
		return this.#fieldsOf(draftKey(of)).words;
	}

	/** Whom `of` names now: itself while it is there, or what came of a closed one. */
	#ownerOf(of: DraftFor) {
		return there(this.#owners).has(draftKey(of)) ? of : this.#closedAs(of);
	}

	#fieldsOf(key: string): Held {
		return this.#leaving.get(key)?.fields ?? heldIn(this.#records.get(key));
	}

	/** `held`, which is in the draft, with its pictures' bytes. */
	#given(of: DraftFor, { words, pictures }: Held): Unsent {
		return {
			words,
			pictures: pictures.flatMap((one) => {
				try {
					return [{ id: one.id, image: this.#pictures.read(one) }];
				} catch (error: unknown) {
					this.dropPicture(of, one.id);
					this.#pictureLost(one.label, error);
					return [];
				}
			}),
		};
	}

	async #settled(of: DraftFor): Promise<void> {
		for (;;) {
			const leaving = this.#leaving.get(draftKey(of));
			if (leaving === undefined) return;
			await leaving.settled;
		}
	}

	/** The draft's words to give a page's field: once no message is on its way. */
	async forPage(of: DraftFor): Promise<string> {
		await this.#settled(of);
		return this.get(of);
	}

	/** Its pictures, in the same way. */
	async picturesForPage(of: DraftFor): Promise<readonly DraftPicture[]> {
		await this.#settled(of);
		return this.#given(of, this.#fieldsOf(draftKey(of))).pictures;
	}

	/** Whether it has neither words nor pictures. */
	isEmpty(of: DraftFor): boolean {
		const { words, pictures } = this.#fieldsOf(draftKey(of));
		return saysNothing(words, pictures);
	}

	/** Which pictures its field has. */
	pictureIds(of: DraftFor): readonly string[] {
		return this.#fieldsOf(draftKey(of)).pictures.map((one) => one.id);
	}

	/**
	 * The person attached a picture to it. Answers why it is not kept, for the
	 * composer to say; undefined: it is. Said again, it is the same one.
	 */
	addPicture(of: DraftFor, { id, image }: DraftPicture): string | undefined {
		// Read by its page as what it is for was closed: what goes on has it.
		const its = this.#ownerOf(of);
		if (its === undefined)
			return "この画像を付けた下書きの相手は、もうありません。";
		const key = draftKey(its);
		const fields = this.#fieldsOf(key);
		if (fields.pictures.some((one) => one.id === id)) return undefined;
		const kept = this.#pictures.keep(id, image, this.#all());
		if (typeof kept === "string") return kept;
		this.#setFields(key, {
			...fields,
			pictures: [...fields.pictures, kept],
		});
		this.#changed(its);
		return undefined;
	}

	/** The person took it away again. */
	dropPicture(of: DraftFor, id: string): void {
		const key = draftKey(of);
		const fields = this.#fieldsOf(key);
		if (!fields.pictures.some((one) => one.id === id)) return;
		this.#setFields(key, {
			...fields,
			pictures: fields.pictures.filter((one) => one.id !== id),
		});
		this.#sweep();
		this.#changed(of);
	}

	/** Every picture of every draft, those of messages on their way too. */
	#all(): readonly KeptPicture[] {
		return this.#records
			.ids()
			.flatMap((key) => heldIn(this.#records.get(key)).pictures);
	}

	/** No file is left of a picture no draft has. */
	#sweep(): void {
		this.#pictures.sweep(this.#all());
	}

	#setFields(key: string, fields: Held): void {
		const leaving = this.#leaving.get(key);
		if (leaving !== undefined) leaving.fields = fields;
		this.#write(key, fields);
	}

	/** `left` is its draft too, ahead of what it has. */
	#ahead(of: DraftFor, left: Held): void {
		const key = draftKey(of);
		this.#setFields(key, together([left, this.#fieldsOf(key)]));
		this.#changed(of);
	}

	/**
	 * The page's fields for it now hold `text`; empty is no draft. Dropped when
	 * what it is for is not there: a report that arrives after that went away is
	 * a draft for nothing.
	 *
	 * `from` is the draft `text` began from, when its page may have been out of
	 * touch: `false`, and nothing is changed, when the draft is another one by
	 * now. The same words said again are taken: their first answer was lost.
	 */
	set(of: DraftFor, text: string, from?: string): boolean {
		if (!there(this.#owners).has(draftKey(of))) {
			// Its field's last word, from a page that went as it was closed.
			const closed = this.#closedAs(of);
			if (closed !== undefined)
				this.#records.set(
					draftKey(closed),
					recordOf({
						...heldIn(this.#records.get(draftKey(closed))),
						words: text,
					}),
				);
			return true;
		}
		if (this.#requestOver(of)) return true;
		const held = this.get(of);
		// What began from the draft a message left began from what it left of it.
		const left = this.#left.get(draftKey(of));
		if (
			from !== undefined &&
			held !== from &&
			held !== text &&
			(left?.from !== from || left.words !== held)
		)
			return false;
		const key = draftKey(of);
		this.#setFields(key, { ...this.#fieldsOf(key), words: text });
		if (held !== text) this.#changed(of);
		return true;
	}

	/**
	 * `words` were typed into `field`, a name its page gave it, before it was told
	 * its draft: on disk from now, after what the draft has. Said again as they
	 * change, until it is answered with what they come after, once no message is
	 * on its way.
	 */
	async begin(of: DraftFor, field: string, words: string): Promise<string> {
		const its = this.#ownerOf(of);
		if (its === undefined || this.#requestOver(its)) return "";
		const key = draftKey(its);
		const leaving = this.#leaving.get(key);
		if (leaving === undefined || this.#begun.get(key)?.field === field) {
			this.#setFields(
				key,
				this.#goneOn(key, this.#fieldsOf(key), { field, words }),
			);
			this.#changed(its);
		} else {
			// Another's stay, with what this one is told.
			if (leaving.begun !== undefined && leaving.begun.field !== field)
				leaving.fields = this.#goneOn(key, leaving.fields, leaving.begun);
			leaving.begun = { field, words };
			this.#write(key, leaving.fields);
			await leaving.settled;
		}
		const begun = this.#begun.get(key);
		return begun?.field === field ? begun.had : "";
	}

	/** `fields` with what a field began with after what they had. */
	#goneOn(
		key: string,
		fields: Held,
		{ field, words }: { readonly field: string; readonly words: string },
	): Held {
		const before = this.#begun.get(key);
		const had = before?.field === field ? before.had : fields.words;
		this.#begun.set(key, { field, had });
		return { ...fields, words: draftOf([had, words]) };
	}

	/**
	 * The person sent `words` and `images` as message `id`: the draft's until its
	 * conversation has it, and `left` is what its field's draft is without it, in
	 * the same write. Its pictures leave the fields now, by what they show: a page
	 * says nothing of them itself.
	 */
	sending(
		of: DraftFor,
		id: PendingId,
		words: string,
		images: readonly SentImage[],
		left: DraftLeft,
	): void {
		const key = draftKey(of);
		let leaving = this.#leaving.get(key);
		// Said again by a phone that had no answer.
		if (this.#kept.has(id) || leaving?.sent.has(id) === true) return;
		if (leaving === undefined) {
			const { promise, resolve } = Promise.withResolvers<void>();
			leaving = {
				sent: new Map(),
				fields: heldIn(this.#records.get(key)),
				settled: promise,
				settle: resolve,
			};
			this.#leaving.set(key, leaving);
		}
		const stay = [...leaving.fields.pictures];
		const pictures = images.flatMap((image) => {
			const file = contentOf(image);
			const at = stay.findIndex((one) => one.file === file);
			return at < 0 ? [] : stay.splice(at, 1);
		});
		leaving.sent.set(id, { words, pictures });
		const fields = { ...leaving.fields, pictures: stay };
		leaving.fields =
			left.field !== undefined
				? this.#goneOn(key, fields, { field: left.field, words: left.words })
				: left.from === undefined || left.from === fields.words
					? { ...fields, words: left.words }
					: fields;
		if (left.from !== undefined)
			this.#left.set(key, { from: left.from, words: leaving.fields.words });
		this.#write(key, leaving.fields);
	}

	/** Message `id` is held in the conversation, on disk: it is no draft any more. */
	kept(of: DraftFor, id: PendingId): void {
		this.#kept.add(id);
		const left = this.#leave(draftKey(of), id, (fields) => fields);
		if (left === undefined) return;
		this.#changed(of);
		if (left.pictures.length === 0) return;
		this.#sweep();
		this.#picturesWent(of);
	}

	/** Message `id` could not be held: what went in it is ahead of the fields' again, as the page puts them. */
	notKept(of: DraftFor, id: PendingId): void {
		this.#leave(draftKey(of), id, (fields, sent) => together([sent, fields]));
	}

	#leave(
		key: string,
		id: PendingId,
		fields: (fields: Held, sent: Held) => Held,
	): Held | undefined {
		const leaving = this.#leaving.get(key);
		const sent = leaving?.sent.get(id);
		if (leaving === undefined || sent === undefined) return undefined;
		leaving.sent.delete(id);
		leaving.fields = fields(leaving.fields, sent);
		if (leaving.sent.size === 0) {
			this.#leaving.delete(key);
			if (leaving.begun !== undefined)
				leaving.fields = this.#goneOn(key, leaving.fields, leaving.begun);
		}
		this.#write(key, leaving.fields);
		if (leaving.sent.size === 0) leaving.settle();
		return sent;
	}

	#write(key: string, fields: Held): void {
		const leaving = this.#leaving.get(key);
		this.#records.set(
			key,
			recordOf(
				together([
					fields,
					{ words: leaving?.begun?.words ?? "", pictures: [] },
				]),
				[...(leaving?.sent ?? [])].map(([id, sent]) => ({ id, ...sent })),
			),
		);
	}

	/** What a draft for what was closed is kept as; undefined: it ends with it. */
	#closedAs(of: DraftFor): DraftFor | undefined {
		if (of.kind === "group") {
			const place = this.#places.get(of.workspaceId);
			return place === undefined ? undefined : { kind: "closedGroup", place };
		}
		const part = draftPartOf(of);
		// A request ends with the program that asked it.
		if (part === undefined || "request" in part || !("agentId" in of))
			return undefined;
		const session =
			this.#owners.sessionOf(of.agentId) ?? this.#sessions.get(of.agentId);
		return session === undefined
			? undefined
			: { kind: "closed", ...session, part: JSON.stringify(part) };
	}

	/**
	 * The Agents and Workspaces there are changed. What was written to an Agent
	 * that is gone goes on with its conversation, and to a Workspace's group with
	 * its folder; an Agent started on such a conversation, and a Workspace opened
	 * on such a folder, is given it before any page draws it; and what is for
	 * nothing any more is dropped.
	 */
	follow(): void {
		const here = there(this.#owners);
		for (const key of this.#records.ids()) {
			if (here.has(key)) continue;
			const closed = this.#closedAs(read(key));
			if (closed !== undefined)
				this.#records.set(
					draftKey(closed),
					recordOf(heldIn(this.#records.get(key))),
				);
		}
		for (const [workspaceId, place] of this.#owners.places()) {
			this.#places.set(workspaceId, place);
			const left = draftKey({ kind: "closedGroup", place });
			const record = this.#records.get(left);
			if (record === undefined) continue;
			this.#ahead({ kind: "group", workspaceId }, heldIn(record));
			this.#records.set(left, undefined);
		}
		const started = this.#owners.startedOn();
		const seen = this.#seen;
		this.#seen = new Set(started.keys());
		if (seen !== undefined)
			for (const [agentId, session] of started) {
				if (seen.has(agentId)) continue;
				this.#sessions.set(agentId, session);
				this.reopened(agentId, session);
			}
		this.#records.prune();
		const agents = this.#owners.agents();
		for (const agentId of this.#asked.keys())
			if (!agents.has(agentId)) this.#asked.delete(agentId);
		const closed = this.#records
			.ids()
			.filter((key) => read(key).kind.startsWith("closed"));
		for (const key of closed.slice(0, -CLOSED_DRAFTS_KEPT))
			this.#records.set(key, undefined);
		this.#sweep();
	}
}

type ClosedKey = Extract<ReturnType<typeof read>, { readonly kind: "closed" }>;

/** Whether a draft is what a closed Agent left on the conversation `session`. */
function isOfSession(
	of: ReturnType<typeof read>,
	{ cli, session }: CliSession,
): of is ClosedKey {
	return of.kind === "closed" && of.cli === cli && of.session === session;
}
