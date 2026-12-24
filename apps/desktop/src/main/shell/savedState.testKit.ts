/** `SavedState` for a test of what is kept in it. */

import { fakeOf } from "../../model/fake.testKit.js";
import type { PersistedAppState } from "../../model/stateRecord.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import type { JsonStateStore } from "../storage/stateStore.js";
import { StateFile } from "../storage/stateFile.js";
import { quietNotices } from "./notices.testKit.js";
import { SavedState } from "./savedState.js";

/** Over `state` itself, for a test to look at; `written`: told of each write of the file. */
export function savedStateOver(
	state: PersistedAppState,
	written: () => void,
): SavedState {
	const model = scratchModel();
	const store = fakeOf<JsonStateStore>("JsonStateStore", {
		path: "/state.json",
		saveState: async () => {
			written();
		},
	});
	return new SavedState(new StateFile(store, state), {
		model: () => model,
		snapshot: () => model.snapshot(),
		notices: quietNotices(),
		accept: () => undefined,
		taken: () => undefined,
	});
}
