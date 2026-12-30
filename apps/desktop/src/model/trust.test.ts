import { expect, it } from "vitest";
import { THIS_MACHINE, machineOfHost, type MachineId } from "./machineId.js";
import {
  canBeParent,
  coveringParents,
  serverId,
  unitKey,
  type TrustGrant,
  type TrustUnit,
} from "./trust.js";
import { loneFolder } from "./trust.testKit.js";

it.each([
  ["/home/user/work", true],
  ["/", false],
  ["//", false],
  ["/.", false],
  ["/home/..", false],
  ["/home/user/", false],
  ["home", false],
])("everything under %s can be trusted at once: %s", (path, answer) => {
  expect(canBeParent(path)).toBe(answer);
});

const HOST = machineOfHost("box");

it("what is trusted on one machine is not trusted under the same path on another", () => {
  const units: ((machine: MachineId) => TrustUnit)[] = [
    (machine) => loneFolder("/home/user/work", machine),
    (machine) => ({ kind: "parent", machine, path: "/home/user/work" }),
    (machine) => ({
      kind: "repository",
      machine,
      commonDir: "/home/user/work/.git",
      worktree: "/home/user/work",
    }),
  ];
  const keys = [THIS_MACHINE, HOST].flatMap((machine) => [
    ...units.map((unit) => unitKey(unit(machine))),
    serverId(machine, "/home/user/work"),
  ]);
  expect(new Set(keys).size).toBe(keys.length);
});

it("the folders that cover a path are told nearest first", () => {
  const parent = (path: string, machine = THIS_MACHINE): TrustGrant => {
    const unit: TrustUnit = { kind: "parent", machine, path };
    return { kind: "unit", id: unitKey(unit), unit, grantedAt: null };
  };
  const near = parent("/home/user/work");
  const far = parent("/home");
  const grants = [
    far,
    near,
    parent("/home/user/workshop"),
    parent("/home/user/work/app", HOST),
  ];
  expect(coveringParents(grants, THIS_MACHINE, "/home/user/work/app")).toEqual([
    near,
    far,
  ]);
});
