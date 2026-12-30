import type { ExtensionContext } from "../../../../packages/extension-api/devhub.js";
import { fakeOf } from "../../src/model/fake.testKit.js";

type Workspace = NonNullable<ExtensionContext["workspace"]>;

/** One that runs in a workspace is in `/`, on this machine unless `info` says. */
export function partContext(
  role: ExtensionContext["place"]["role"],
  info: Partial<Workspace["info"]> = {},
  exec?: ExtensionContext["host"]["exec"],
): ExtensionContext {
  return fakeOf<ExtensionContext>("ExtensionContext", {
    place: { role },
    workspace:
      role === "ui"
        ? undefined
        : fakeOf<Workspace>("Workspace", {
            info: {
              id: "w",
              label: "w",
              folder: "/",
              machine: { kind: "local" },
              ...info,
            },
          }),
    host: fakeOf<ExtensionContext["host"]>("host", { exec }),
  });
}
