/** The one spelling of a machine's id, and what is read out of it. */

import { describe, expect, it } from "vitest";
import {
  sshHostOf,
  isMachineId,
  isThisMachine,
  machineId,
  machineOfHost,
  machineIdOf,
  THIS_MACHINE,
  namesOfMachine,
} from "./machineId.js";
import { machineLabel } from "./machineName.js";
import {
  locationOnMachine,
  requestedOnMachine,
  workspaceRoot,
} from "./location.js";

const BOX = machineOfHost("build-box");

describe("a machine's id", () => {
  it("is spelled as the files and the shims already hold it", () => {
    expect([THIS_MACHINE, BOX]).toEqual(["local", "ssh:build-box"]);
  });

  it("says whose machine it is, and its host", () => {
    expect([THIS_MACHINE, BOX].map(isThisMachine)).toEqual([true, false]);
    expect([THIS_MACHINE, BOX].map(sshHostOf)).toEqual([
      undefined,
      "build-box",
    ]);
  });

  it.each([THIS_MACHINE, BOX])("is a place's on %s, and back", (machine) => {
    const place = locationOnMachine(machine, workspaceRoot("/srv/api"));
    expect(machineIdOf(place)).toBe(machine);
    expect(place.path).toBe("/srv/api");
    const asked = requestedOnMachine(machine, "~/api");
    expect(machineIdOf(asked)).toBe(machine);
    expect(asked.path).toBe("~/api");
  });

  it.each(["", "ssh:", "ssh:a b", "Local", "build-box", "container:x@local"])(
    "is not %j, which came from outside",
    (raw) => {
      expect(isMachineId(raw)).toBe(false);
      expect(() => machineId(raw)).toThrow("does not name a machine");
    },
  );

  it("is what an id from outside says, unchanged", () => {
    expect(machineId("local")).toBe(THIS_MACHINE);
    expect(machineId("ssh:build-box")).toBe(BOX);
  });
});

it("is called one thing in a list", () => {
  expect(namesOfMachine(THIS_MACHINE)).toEqual({});
  expect(namesOfMachine(BOX)).toEqual({ host: "build-box" });
  expect(machineLabel(BOX, "laptop")).toBe("build-box（SSH）");
  expect(machineLabel(THIS_MACHINE, "laptop")).toBe("このマシン（laptop）");
  expect(machineLabel(THIS_MACHINE)).toBe("このマシン");
});
