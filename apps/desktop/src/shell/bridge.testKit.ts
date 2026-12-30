import type { ShellBridge } from "../ipc/contract";
import { type Answers, fakeOf } from "../model/fake.testKit";

export const shellBridgeOf = (own: Answers<ShellBridge>): ShellBridge =>
  fakeOf<ShellBridge>("ShellBridge", own);

/** A bridge that hears nothing and answers nothing, but for `own`'s members. */
export function quietBridge<Page extends object = ShellBridge>(
  own: Answers<NoInfer<Page>> = {},
): Page {
  return new Proxy(own as Page, {
    get: (target, name) =>
      (Reflect.get(target, name) as unknown) ??
      (String(name).startsWith("on")
        ? () => () => undefined
        : () => Promise.resolve(undefined)),
  });
}
