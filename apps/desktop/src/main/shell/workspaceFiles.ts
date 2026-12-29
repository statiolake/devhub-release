/**
 * A Workspace's files, listed for a question of the picker page
 * (`QuickPickRequestWire.files`): the Editor's own search on the Workspace's
 * machine (`editorHost/search.ts`), one at a time.
 */

import type { WorkspaceId } from "../../model/ids.js";
import type { EditorSearchEventWire } from "../../ipc/editorFiles.js";
import type { AppModel } from "../../model/appModel.js";
import { EditorSearch } from "../editorHost/search.js";
import { runtimeFor } from "../runtime/registry.js";
import { openWorkspace } from "./openNamed.js";

export class WorkspaceFiles {
	#search: EditorSearch | undefined;

	constructor(
		private readonly ports: {
			readonly model: () => AppModel;
			readonly tell: (event: EditorSearchEventWire) => void;
		},
	) {}

	list(workspaceId: WorkspaceId, id: number): void {
		this.#search?.close();
		this.#search = undefined;
		const workspace = openWorkspace(this.ports.model(), workspaceId);
		this.#search = new EditorSearch(
			runtimeFor(workspace.location),
			workspace.root,
			this.ports.tell,
		);
		this.#search.start({ id, kind: "files" });
	}

	stop(id: number): void {
		this.#search?.cancel(id);
	}
}
