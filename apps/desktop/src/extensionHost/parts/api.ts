/**
 * `@devhub/api`'s values at run time (`packages/extension-api/devhub.d.ts`
 * declares them): `apiVersion` and `PermissionError`. One instance per part
 * process, shared by the module a part imports and the context that throws
 * it, so `instanceof PermissionError` holds in the part's code.
 *
 * Pure: a `ui` part's Worker (XT4) provides the same module.
 */

import {
  EXTENSION_API_VERSION,
  type Capability,
} from "../../ipc/extensionManifest.js";

export const apiVersion = EXTENSION_API_VERSION;

export class PermissionError extends Error {
  override readonly name = "PermissionError";
  readonly capability: Capability;
  readonly hostsLine?: string;

  constructor(message: string, capability: Capability, hostsLine?: string) {
    super(message);
    this.capability = capability;
    if (hostsLine !== undefined) this.hostsLine = hostsLine;
  }
}
