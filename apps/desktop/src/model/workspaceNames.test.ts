/** Which open Workspace a word typed names (`--workspace`). */

import { describe, expect, it } from "vitest";
import { machineOfHost, THIS_MACHINE } from "./machineId.js";
import type { WorkspaceRoot } from "./location.js";
import { findWorkspace } from "./workspaceNames.js";
import { aWorkspaceId } from "./ids.testKit.js";

const here = {
  id: aWorkspaceId("w1"),
  machine: THIS_MACHINE,
  root: "/srv/app" as WorkspaceRoot,
  name: "app",
  scratch: false,
};
const there = {
  ...here,
  id: aWorkspaceId("w2"),
  machine: machineOfHost("nas"),
};

describe("a folder typed as a Workspace", () => {
  it("is found however it was written, as it is when it is opened", () => {
    for (const typed of ["/srv/app/", "/srv//app", "/srv/x/../app/."])
      expect(findWorkspace([here, there], typed, THIS_MACHINE), typed).toBe(
        here,
      );
  });

  it("is the asker's machine's, and refused where the asker cannot say which", () => {
    expect(findWorkspace([here, there], "/srv/app", there.machine)).toBe(there);
    expect(() => findWorkspace([here, there], "/srv/app", undefined)).toThrow();
    expect(findWorkspace([there], "/srv//app", undefined)).toBe(there);
  });
});
