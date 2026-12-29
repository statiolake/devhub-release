/**
 * What git says of an Editor's Workspace, while something in the Editor
 * shows it: the file tree's colours, a tab's, the marks beside a file's
 * lines. Main's half is `main/shell/checkoutChanges.ts`, the one reader of a
 * checkout's changes.
 */

import type { GitReading } from "../model/gitChanges.js";
import { call, family, push, send } from "./calls.js";
import type { Decoding } from "../model/textEncoding.js";
import { decoding } from "./editorFiles.js";
import { flag, takes, text } from "./takes.js";

/**
 * A file as git's index has it, which the marks beside its lines are
 * against:
 * - `text`: its text, without a byte order mark, line ends as they are;
 * - `none`: there is nothing to compare with, and why, as it is shown.
 */
export type GitBaseWire =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "none"; readonly reason: string };

export const EDITOR_GIT_CALLS = family(
	"editorGit",
	{
		/** Whether this Editor shows anything git's: nothing is read for one that does not. */
		followEditorGit: send<(follow: boolean) => void>({
			heard: takes(["follow", flag]),
		}),
		/** What the checkout's changes are now. */
		onEditorGit: push<GitReading>(),
		readEditorGitBase: call<(path: string, decoding: Decoding) => GitBaseWire>({
			heard: takes(["path", text], ["decoding", decoding]),
		}),
	},
	"editor",
);
