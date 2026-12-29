/**
 * The files a text draws (`![alt](path)`), as whoever draws one asks for
 * them: a conversation of its Agent's machine, an escalation's thread of this
 * Mac, the Editor's Markdown preview of its Workspace's machine. Read by one
 * reader (`main/agent/conversation/embedFiles.ts`), by the same rules.
 */

import { type Call, call } from "./calls.js";
import {
	absolutePath,
	listOf,
	type NamedTakes,
	optional,
	type Take,
	takes,
	text,
} from "./takes.js";

/** A file a text embeds, as read from its machine. */
export interface EmbedFileWire {
	readonly mediaType: string;
	readonly bytes: Uint8Array;
	/** What `embedSignature` answers for these bytes. */
	readonly signature: string;
}

type Asked<
	Who extends readonly unknown[],
	Rest extends readonly unknown[],
	R,
> = (...given: [...Who, ...Rest]) => R;

/**
 * The three calls. `Who`: what a page names before the rest, where one page
 * asks for several machines (an Agent's id); `who` takes it.
 */
export function embedCalls<
	Who extends readonly unknown[] = [],
	Heard extends readonly unknown[] = Who,
>(...who: NamedTakes<Heard>) {
	const asked = <Rest extends readonly unknown[], R>(
		...rest: NamedTakes<Rest>
	): Call<Asked<Who, Rest, R>, [...Heard, ...Rest]> =>
		call<Asked<Who, Rest, R>, [...Heard, ...Rest]>({
			heard: takes(
				...([...who, ...rest] as unknown as readonly (readonly [
					string,
					Take<unknown>,
				])[]),
			) as (given: readonly unknown[]) => [...Heard, ...Rest],
		});
	return {
		/**
		 * Which of `paths`, as the text spells them (absolute, `~/…`, or relative
		 * to `cwd`), name a file on the machine: each answered, in order, with the
		 * file's absolute path or `null`. `cwd` is `undefined` only when every
		 * path is absolute or `~/…`.
		 */
		resolvePaths: asked<
			[cwd: string | undefined, paths: readonly string[]],
			readonly (string | null)[]
		>(["cwd", optional(text)], ["paths", listOf(text)]),
		/**
		 * The bytes of one: an absolute path `resolvePaths` answered, of a type an
		 * embed draws, at most `MAX_EMBED_BYTES`, which is checked where it is read. `null`
		 * when there is no such file; rejects with the reason it may not be read.
		 */
		readEmbedFile: asked<[path: string], EmbedFileWire | null>([
			"path",
			absolutePath,
		]),
		/**
		 * What changes when that file does (its size, time and checksum), or
		 * `null` when it is gone: asked while an embed is on screen, so a file
		 * written again is drawn again.
		 */
		embedSignature: asked<[path: string], string | null>([
			"path",
			absolutePath,
		]),
	};
}
