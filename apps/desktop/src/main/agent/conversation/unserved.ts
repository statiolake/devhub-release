/** It is always answered, so that it does not wait. */
import { RPC_ERRORS } from "../../../ipc/extensionHost.js";
export const unservedWords = (method: string): string =>
	`DevHub does not serve ${method}`;

/** For Codex and ACP. */
export const unservedError = (method: string) => ({
	code: RPC_ERRORS.methodNotFound,
	message: unservedWords(method),
});
