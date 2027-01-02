/**
 * The keeper of the person's unsent words, held by main and kept in
 * `unsent.json` (`docs/drafts.md`).
 *
 * Each of the page's reports is the whole of what a field holds, and main keeps
 * the last one. Of pictures it says that one was attached or taken away, never
 * which there are: two pages of one draft take nothing from each other.
 */

import { HoldCounts } from "../holdCounts.js";
import { sameJson } from "../../model/jsonValue.js";
import { named } from "../../model/cutText.js";
import { type LeaveOut, eachRead } from "../storage/jsonFile.js";
import type { AgentId, EscalationId, WorkspaceId } from "../../model/ids.js";
import { isRecord } from "../../model/record.js";
import type { FileSaid } from "../storage/fileSaid.js";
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
import { composersKey, eachFieldsOwn } from "./oldRequestDrafts.js";
import type { SessionMetaKeeper } from "../shell/sessionMetaKeeper.js";

export const UNSENT_FILE = "unsent.json";
export const UNSENT_PICTURES = "unsent-pictures";

function textOf(words: unknown, of: DraftFor): string {
	if (typeof words !== "string")
		throw new RecordRefused(`the draft of ${draftKey(of)} is not text`);
	return words;
}

interface Held {
	readonly words: string;
	readonly pictures: readonly KeptPicture[];
}

const NOTHING: Held = { words: "", pictures: [] };

/** What went in a message that its conversation has not said it holds. */
interface Sent extends Held {
	readonly id: PendingId;
}

/** What a draft with a picture, or with messages on their way, is kept as. */
interface WholeRecord extends Held {
	/** Oldest first; none of it in `words` or `pictures`. */
	readonly sent?: readonly Sent[];
}

/** Its words alone, where there is nothing else. */
type Recorded = string | WholeRecord;

const wholeOf = (record: Recorded): WholeRecord =>
	typeof record === "string" ? { words: record, pictures: [] } : record;

/** What is on its way is ahead of the rest. */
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

/** The earlier ones first. */
const together = (all: readonly Held[]): Held => ({
	words: draftOf(all.map((one) => one.words)),
	pictures: all.flatMap((one) => one.pictures),
});

const UNSENT: AgentRecordsKind<Recorded, DraftFor> = {
	id: keyedDraft,
	written: draftKey,
	key: "words",
	called: "送っていない下書き",
	lost: "送っていない下書きは空から始めます",
	before: (key, record) => eachFieldsOwn(composersKey(key), record),
	together: (earlier, later) => {
		const all = [wholeOf(earlier), wholeOf(later)];
		const sent = all.flatMap((one) => one.sent ?? []);
		return recordOf(together(all), sent) ?? "";
	},
	decode: (words, of, leaveOut) => {
		if (!isRecord(words)) return textOf(words, of);
		const { sent } = words as { readonly sent?: unknown };
		if (sent === undefined) return heldOf(words, of, leaveOut);
		if (!Array.isArray(sent))
			throw new RecordRefused(`the messages of ${draftKey(of)} are not a list`);
		return {
			...heldOf(words, of, leaveOut),
			sent: eachRead(
				sent as unknown[],
				leaveOut,
				() => `送信の途中だったメッセージ（${named(draftKey(of))}）`,
				(one) => ({
					...heldOf(one, of, leaveOut),
					id: pendingId(
						textOf((one as { readonly id?: unknown } | null)?.id, of),
					),
				}),
			),
		};
	},
};

function heldOf(value: unknown, of: DraftFor, leaveOut: LeaveOut): Held {
	const { words, pictures } = (value ?? {}) as Partial<
		Record<keyof Held, unknown>
	>;
	if (!Array.isArray(pictures))
		throw new RecordRefused(`the pictures of ${draftKey(of)} are not a list`);
	return {
		words: textOf(words, of),
		pictures: eachRead(
			pictures as unknown[],
			leaveOut,
			() => `下書きに付けた画像（${named(draftKey(of))}）`,
			(one) => {
				const picture = keptPicture(one);
				if (picture === undefined)
					throw new RecordRefused(`a picture of ${draftKey(of)} is not one`);
				return picture;
			},
		),
	};
}

/**
 * The files drafts were in before there was one keeper of them. One that is
 * there is read once, its words moved, and removed.
 */
const BEFORE: readonly {
	readonly file: string;
	readonly lost: string;
	readonly kind: "agent" | "group";
	/** What an id in the file was of. */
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
		lost: "ワークスペースのグループの未送信の下書きは空から始めます",
		kind: "group",
		by: "workspaceId",
	},
];

export interface DraftOwners {
	readonly agents: () => KeptIds;
	readonly workspaces: () => KeptIds<WorkspaceId>;
	readonly sessionOf: SessionMetaKeeper["cliSessionOf"];
	readonly startedOn: () => ReadonlyMap<AgentId, CliSession>;
	/**
	 * Whether the Agent's conversation holds the message on disk, as DevHub
	 * starts.
	 */
	readonly holds: (agentId: AgentId, message: PendingId) => boolean;
	/** Where each open Workspace is (`locationKey`). */
	readonly places: () => ReadonlyMap<WorkspaceId, string>;
}

/**
 * Those closed last. DevHub is not told when a CLI deletes a conversation of
 * its own, or when a folder is deleted.
 */
export const CLOSED_DRAFTS_KEPT = 500;

function there(owners: DraftOwners): KeptIds<DraftFor> {
	const agents = owners.agents();
	const workspaces = owners.workspaces();
	return {
		has: (of) => {
			if ("agentId" in of) return agents.has(of.agentId);
			if ("workspaceId" in of) return workspaces.has(of.workspaceId);
			return true;
		},
	};
}

/** Words typed into a field that has not been told what draft there was. */
type Begun = Required<Pick<DraftLeft, "field" | "words">>;

/** A draft while messages of its field are on their way. */
interface Leaving {
	/** What went in them, oldest first. */
	readonly sent: Map<PendingId, Held>;
	/** What the page last said of its fields, without what went in the messages. */
	fields: Held;
	/** Comes after `fields`, once its field is told them. */
	begun?: Begun;
	readonly settled: Promise<void>;
	readonly settle: () => void;
}

export class Drafts {
	readonly #records: AgentRecords<Recorded, DraftFor>;
	readonly #pictures: DraftPictures;
	readonly #leaving = new Map<string, Leaving>();
	/**
	 * By draft, the field that began last before it was told what there was, and
	 * that.
	 */
	readonly #begun = new Map<
		string,
		{ readonly field: string; readonly had: string }
	>();
	/** By Agent whose conversation is read, the requests open in it (`asks`). */
	readonly #asked = new Map<AgentId, ReadonlySet<RequestId>>();
	/**
	 * The messages of this run that their conversations hold or held: said again
	 * by a phone, they are no draft.
	 */
	readonly #kept = new Set<PendingId>();
	#changed: (of: DraftFor) => void = () => undefined;
	#picturesWent: (of: DraftFor) => void = () => undefined;
	#pictureLost: (label: string, error: unknown) => void = () => undefined;
	/** By draft, the one a phone's last message left, and what was left of it. */
	readonly #left = new Map<
		string,
		Required<Pick<DraftLeft, "from" | "words">>
	>();
	/**
	 * The board's drafts whose words are being given to whom they are for
	 * (`carried`).
	 */
	readonly #carried = new HoldCounts<string>();
	readonly #owners: DraftOwners;
	/** The session each Agent was started on or was being closed on. */
	readonly #sessions = new Map<AgentId, CliSession>();
	/** Where each Workspace of this run is or was. */
	readonly #places = new Map<WorkspaceId, string>();
	/**
	 * The Agents started on a session that were there already; undefined: none was
	 * looked for.
	 */
	#seen: Set<AgentId> | undefined;

	private constructor(
		records: AgentRecords<Recorded, DraftFor>,
		pictures: DraftPictures,
		owners: DraftOwners,
	) {
		this.#records = records;
		this.#pictures = pictures;
		this.#owners = owners;
		pictures.setAside(this.#all());
		this.#sweep();
	}

	/** `AgentRecords.load` of the drafts in `folder`. */
	static load(
		folder: string,
		owners: DraftOwners,
	): { readonly drafts: Drafts; readonly refused: readonly FileSaid[] } {
		const {
			records,
			refused,
			read: named,
		} = AgentRecords.load(join(folder, UNSENT_FILE), UNSENT, () =>
			there(owners),
		);
		// What was on its way when DevHub ended is a message, if it got there.
		for (const of of records.ids()) {
			const record = records.get(of);
			if (record === undefined || !("agentId" in of)) continue;
			const { sent, ...fields } = wholeOf(record);
			if (sent === undefined) continue;
			const back = sent.filter((one) => !owners.holds(of.agentId, one.id));
			records.set(of, recordOf(together([...back, fields])));
		}
		const all = [refused];
		for (const { file, lost, kind, by } of BEFORE) {
			const path = join(folder, file);
			if (!existsSync(path)) continue;
			const before = AgentRecords.load(
				path,
				{
					id: (written) => draftFor({ kind, [by]: written }),
					written: draftKey,
					key: "drafts",
					called: UNSENT.called,
					lost,
					decode: textOf,
				},
				() => ({ has: () => true }),
			);
			all.push(before.refused);
			for (const of of before.records.ids())
				records.set(of, before.records.get(of));
			removeFile(path);
		}
		return {
			drafts: new Drafts(
				records,
				new DraftPictures(join(folder, UNSENT_PICTURES), named),
				owners,
			),
			refused: all.filter((one) => one !== undefined),
		};
	}

	/**
	 * The Agent is being closed on `session`: what is written to it goes on with
	 * that.
	 */
	closing(agentId: AgentId, session: CliSession): void {
		this.#sessions.set(agentId, session);
	}

	/**
	 * The Agent goes on with `session` now: what was written there when it was
	 * closed is the Agent's from here, ahead of what is written to it. Answers
	 * what came to its composer.
	 */
	reopened(agentId: AgentId, session: CliSession): Unsent {
		let composer = NOTHING;
		for (const of of this.#records.ids()) {
			if (!isOfSession(of, session)) continue;
			const left = heldIn(this.#records.get(of));
			if (of.part.kind === "agent") composer = left;
			this.#ahead(draftIn(agentId, of.part), left);
			this.#records.set(of, undefined);
		}
		return this.#given({ kind: "agent", agentId }, composer);
	}

	/** The CLI has the conversation no more. */
	conversationGone(session: CliSession): void {
		for (const of of this.#records.ids())
			if (isOfSession(of, session)) this.#records.set(of, undefined);
		this.#sweep();
	}

	onChanged(changed: (of: DraftFor) => void): void {
		this.#changed = changed;
	}

	/** Hear of each whose pictures a message took along, from now on. */
	onPicturesWent(went: (of: DraftFor) => void): void {
		this.#picturesWent = went;
	}

	onPictureLost(lost: (label: string, error: unknown) => void): void {
		this.#pictureLost = lost;
	}

	/**
	 * The escalations the person has an unsent answer for, on whichever page they
	 * wrote it.
	 */
	answering(): ReadonlySet<EscalationId> {
		return new Set(
			this.#records
				.ids()
				.flatMap((of) => (of.kind === "escalation" ? [of.escalationId] : [])),
		);
	}

	/**
	 * The Agents something is written to, a request's answer aside: that ends with
	 * the program that asked, whose waiting a close asks about.
	 */
	agentsWritten(): ReadonlySet<AgentId> {
		return new Set(
			this.#records
				.ids()
				.flatMap((of) =>
					"agentId" in of && !("request" in of) ? [of.agentId] : [],
				),
		);
	}

	board(): readonly BoardDraft[] {
		return this.#boardOf(() => true).map((of) => ({
			of,
			...this.#given(of, this.#fieldsOf(of)),
		}));
	}

	/**
	 * `act` gives the person's words to whom the board's draft of `its` is for,
	 * and is what it answers. The draft ends once it did, but for what was written
	 * since; until then nothing else ends it (`endOf`): a task that ends by these
	 * very words leaves none unsent.
	 */
	async carried<T>(
		its: (of: BoardDraftFor) => boolean,
		act: () => T | Promise<T>,
	): Promise<T> {
		const going = this.#boardOf(its).map((of) => ({
			of,
			had: this.#records.get(of),
		}));
		for (const { of } of going) this.#carried.hold(draftKey(of));
		try {
			const answer = await act();
			for (const { of, had } of going)
				if (sameJson(this.#records.get(of), had)) this.#end(of);
			this.#sweep();
			return answer;
		} finally {
			for (const { of } of going) {
				this.#carried.letGo(draftKey(of));
				this.#changed(of);
			}
		}
	}

	/** The board's drafts for what is `gone`, taken out. */
	endOf(gone: (of: BoardDraftFor) => boolean): readonly BoardDraft[] {
		const ended = this.#boardOf(gone).filter(
			(of) => !this.#carried.has(draftKey(of)),
		);
		if (ended.length === 0) return [];
		const words = ended.map((of) => {
			const fields = this.#fieldsOf(of);
			this.#end(of);
			return { of, ...this.#given(of, fields) };
		});
		this.#sweep();
		return words;
	}

	#boardOf(which: (of: BoardDraftFor) => boolean): readonly BoardDraftFor[] {
		return this.#records.ids().filter(isBoardDraft).filter(which);
	}

	#end(of: DraftFor): void {
		this.#records.set(of, undefined);
		this.#begun.delete(draftKey(of));
	}

	/**
	 * The requests open in the Agent's conversation are `open` now; undefined: it
	 * is not read, or is being read again, which says nothing of them. What was
	 * written for another ends.
	 */
	asks(agentId: AgentId, open: readonly RequestId[] | undefined): void {
		if (open === undefined) {
			this.#asked.delete(agentId);
			return;
		}
		this.#asked.set(agentId, new Set(open));
		for (const of of this.#records.ids())
			if ("agentId" in of && of.agentId === agentId && this.#requestOver(of))
				this.#end(of);
	}

	/** What is said of one for a request that is open no more is late. */
	#requestOver(of: DraftFor): boolean {
		return (
			"request" in of && this.#asked.get(of.agentId)?.has(of.request) === false
		);
	}

	/** Without the words of a message on its way. */
	get(of: DraftFor): string {
		return this.#fieldsOf(of).words;
	}

	/** Itself while it is there, or what came of a closed one. */
	#ownerOf(of: DraftFor) {
		return there(this.#owners).has(of) ? of : this.#closedAs(of);
	}

	#fieldsOf(of: DraftFor): Held {
		return (
			this.#leaving.get(draftKey(of))?.fields ?? heldIn(this.#records.get(of))
		);
	}

	/** `held` is in the draft; its pictures are given with their bytes. */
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

	/**
	 * To give a page's field: once no message is on its way, so that it is given
	 * no words that are about to be a message, and misses none that will not be.
	 */
	async forPage(of: DraftFor): Promise<string> {
		await this.#settled(of);
		return this.get(of);
	}

	/** As `forPage`. */
	async picturesForPage(of: DraftFor): Promise<readonly DraftPicture[]> {
		await this.#settled(of);
		return this.#given(of, this.#fieldsOf(of)).pictures;
	}

	isEmpty(of: DraftFor): boolean {
		const { words, pictures } = this.#fieldsOf(of);
		return saysNothing(words, pictures);
	}

	pictureIds(of: DraftFor): readonly string[] {
		return this.#fieldsOf(of).pictures.map((one) => one.id);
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
		const fields = this.#fieldsOf(its);
		if (fields.pictures.some((one) => one.id === id)) return undefined;
		const kept = this.#pictures.keep(id, image, this.#all());
		if (kept.kind === "refused") return kept.refusal;
		this.#setFields(its, {
			...fields,
			pictures: [...fields.pictures, kept.value],
		});
		this.#changed(its);
		return undefined;
	}

	dropPicture(of: DraftFor, id: string): void {
		const its = this.#ownerOf(of);
		if (its === undefined) return;
		const fields = this.#fieldsOf(its);
		if (!fields.pictures.some((one) => one.id === id)) return;
		this.#setFields(its, {
			...fields,
			pictures: fields.pictures.filter((one) => one.id !== id),
		});
		this.#sweep();
		this.#changed(its);
	}

	/** Those of messages on their way too. */
	#all(): readonly KeptPicture[] {
		return this.#records
			.ids()
			.flatMap((of) => heldIn(this.#records.get(of)).pictures);
	}

	#sweep(): void {
		this.#pictures.sweep(this.#all());
	}

	#setFields(of: DraftFor, fields: Held): void {
		const leaving = this.#leaving.get(draftKey(of));
		if (leaving !== undefined) leaving.fields = fields;
		this.#write(of, fields);
	}

	/** `left` is its draft too, ahead of what it has. */
	#ahead(of: DraftFor, left: Held): void {
		this.#setFields(of, together([left, this.#fieldsOf(of)]));
		this.#changed(of);
	}

	/**
	 * The page's fields for it now hold `text`; empty is no draft. A report that
	 * arrives after what it is for went away is a draft for nothing, and dropped.
	 *
	 * `from` is the draft `text` began from, when its page may have been out of
	 * touch: `false`, and nothing is changed, when the draft is another one by
	 * now. The same words said again are taken: their first answer was lost.
	 */
	set(of: DraftFor, text: string, from?: string): boolean {
		if (!there(this.#owners).has(of)) {
			// Its field's last word, from a page that went as it was closed.
			const closed = this.#closedAs(of);
			if (closed !== undefined)
				this.#records.set(
					closed,
					recordOf({
						...heldIn(this.#records.get(closed)),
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
		this.#setFields(of, { ...this.#fieldsOf(of), words: text });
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
				its,
				this.#goneOn(its, this.#fieldsOf(its), { field, words }),
			);
			this.#changed(its);
		} else {
			// Another field's stay, with what this one is told.
			if (leaving.begun !== undefined && leaving.begun.field !== field)
				leaving.fields = this.#goneOn(its, leaving.fields, leaving.begun);
			leaving.begun = { field, words };
			this.#write(its, leaving.fields);
			await leaving.settled;
		}
		const begun = this.#begun.get(key);
		return begun?.field === field ? begun.had : "";
	}

	/** What the field began with goes after what `fields` had. */
	#goneOn(of: DraftFor, fields: Held, { field, words }: Begun): Held {
		const key = draftKey(of);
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
				fields: heldIn(this.#records.get(of)),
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
				? this.#goneOn(of, fields, { field: left.field, words: left.words })
				: left.from === undefined || left.from === fields.words
					? { ...fields, words: left.words }
					: fields;
		if (left.from !== undefined)
			this.#left.set(key, { from: left.from, words: leaving.fields.words });
		this.#write(of, leaving.fields);
	}

	/** Message `id` is held in the conversation, on disk. */
	kept(of: DraftFor, id: PendingId): void {
		this.#kept.add(id);
		const left = this.#leave(of, id, (fields) => fields);
		if (left === undefined) return;
		this.#changed(of);
		if (left.pictures.length === 0) return;
		this.#sweep();
		this.#picturesWent(of);
	}

	/**
	 * What went in message `id` is ahead of the fields' again, as the page puts
	 * them.
	 */
	notKept(of: DraftFor, id: PendingId): void {
		this.#leave(of, id, (fields, sent) => together([sent, fields]));
	}

	#leave(
		of: DraftFor,
		id: PendingId,
		fields: (fields: Held, sent: Held) => Held,
	): Held | undefined {
		const key = draftKey(of);
		const leaving = this.#leaving.get(key);
		const sent = leaving?.sent.get(id);
		if (leaving === undefined || sent === undefined) return undefined;
		leaving.sent.delete(id);
		leaving.fields = fields(leaving.fields, sent);
		if (leaving.sent.size === 0) {
			this.#leaving.delete(key);
			if (leaving.begun !== undefined)
				leaving.fields = this.#goneOn(of, leaving.fields, leaving.begun);
		}
		this.#write(of, leaving.fields);
		if (leaving.sent.size === 0) leaving.settle();
		return sent;
	}

	#write(of: DraftFor, fields: Held): void {
		const leaving = this.#leaving.get(draftKey(of));
		this.#records.set(
			of,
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
			: { kind: "closed", ...session, part };
	}

	/**
	 * The Agents and Workspaces there are changed. An Agent started on a closed
	 * conversation, and a Workspace opened on a closed one's folder, is given what
	 * was written there before any page draws it.
	 */
	follow(): void {
		const here = there(this.#owners);
		for (const of of this.#records.ids()) {
			if (here.has(of)) continue;
			const closed = this.#closedAs(of);
			if (closed !== undefined)
				this.#records.set(closed, recordOf(heldIn(this.#records.get(of))));
		}
		for (const [workspaceId, place] of this.#owners.places()) {
			this.#places.set(workspaceId, place);
			const left: DraftFor = { kind: "closedGroup", place };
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
			.filter((of) => of.kind === "closed" || of.kind === "closedGroup");
		for (const of of closed.slice(0, -CLOSED_DRAFTS_KEPT))
			this.#records.set(of, undefined);
		this.#sweep();
	}
}

type Closed = Extract<DraftFor, { readonly kind: "closed" }>;

function isOfSession(of: DraftFor, { cli, session }: CliSession): of is Closed {
	return of.kind === "closed" && of.cli === cli && of.session === session;
}
