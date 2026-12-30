import type { JsonValue } from "../../model/jsonValue.js";
import { RPC_ERRORS, RpcError, refused } from "../../ipc/extensionHost.js";
import type { Caller } from "../../ipc/extensionAccess.js";
import { argumentReaders } from "../../model/extensions/arguments.js";

export type Service = (
  caller: Caller,
  args: readonly JsonValue[],
  subscription: string | undefined,
) => JsonValue | Promise<JsonValue>;

export const read = argumentReaders(refused);

/**
 * A part that does not start until its Workspace's folder is trusted
 * (`ext/deliver`'s `untrusted`): no failure.
 */
export class WaitsForTrust extends RpcError {
  constructor(message: string) {
    super({ code: RPC_ERRORS.refused, message });
  }
}
