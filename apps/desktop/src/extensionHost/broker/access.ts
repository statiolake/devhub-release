/**
 * What answers a part's call in the broker, and how its arguments are read;
 * what a part may do at all is `ipc/extensionAccess.ts`.
 */

import type { JsonValue } from "../../model/jsonValue.js";
import { RPC_ERRORS, RpcError } from "../../ipc/extensionHost.js";
import { type Caller, refused } from "../../ipc/extensionAccess.js";
import { argumentReaders } from "../../model/extensions/arguments.js";

/** What answers a member. */
export type Service = (
  caller: Caller,
  args: readonly JsonValue[],
  subscription: string | undefined,
) => JsonValue | Promise<JsonValue>;

/** A part's arguments, read and refused in words. */
export const read = argumentReaders(refused);

/** A part that can run the folder's code, in a folder that is not trusted: not started until it is, and no failure. */
export class WaitsForTrust extends RpcError {
  constructor(message: string) {
    super({ code: RPC_ERRORS.refused, message });
  }
}
