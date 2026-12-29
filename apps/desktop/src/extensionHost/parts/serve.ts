/**
 * What a part's own side answers its host, whichever runs it: a process
 * (`runner.ts`) or a Worker (`extensionUiRunner/worker.ts`). `part/activate`
 * with the context (`context.ts`), another part's `part/call`, a
 * subscription's `part/event`.
 */

import type { PartModule } from "../../../../../packages/extension-api/devhub.js";
import type { PartInit } from "../../ipc/extensionBroker.js";
import type { RpcPeer } from "../../ipc/extensionHost.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { PartContext } from "./context.js";

/** Serve the part `load` gives, on `rpc`; answers what lets it go (`deactivate`). `readFile`: the context's. */
export function servePart(
  rpc: RpcPeer,
  load: (init: PartInit) => Promise<Partial<PartModule>>,
  readFile?: ConstructorParameters<typeof PartContext>[2],
): () => Promise<void> {
  let context: PartContext | undefined;
  let module: Partial<PartModule> | undefined;
  const activated = (): PartContext => {
    if (context === undefined) throw new Error("the part is not activated");
    return context;
  };
  rpc.handle("part/activate", async (init) => {
    if (context !== undefined)
      throw new Error("this part is activated already");
    const { role } = init;
    const extension = init.extension.repository;
    context = new PartContext(
      init,
      {
        call: (member, args, subscription) =>
          rpc.request("ext/call", {
            extension,
            role,
            member,
            args,
            ...(subscription === undefined ? {} : { subscription }),
          }),
        notify: (member, args) =>
          rpc.notify("ext/notify", { extension, role, member, args }),
        unsubscribe: (subscription) =>
          rpc.notify("ext/unsubscribe", { extension, role, subscription }),
        callPart: (to, method, args, workspace) =>
          rpc.request("part/call", {
            extension,
            from: role,
            to,
            method,
            args,
            ...(workspace === undefined ? {} : { workspace }),
          }),
      },
      readFile,
    );
    module = await load(init);
    if (typeof module.activate !== "function")
      throw new Error(`${init.main} exports no activate(ctx)`);
    await module.activate(context.ctx);
    return null;
  });
  rpc.handle(
    "part/call",
    async (params): Promise<JsonValue> =>
      activated().callHandler(params.method, params.args),
  );
  rpc.handle(
    "part/event",
    async (params): Promise<JsonValue> =>
      activated().event(params.message, params.subscription, params.args),
  );
  return async () => {
    await module?.deactivate?.();
  };
}
