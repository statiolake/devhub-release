import { anEscalationNumber, aTroubleNumber } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
  type RaisedLabel,
  raisedMark,
  raisedRef,
  readRaised,
} from "./raised.js";

describe("a reference to an escalation or a trouble", () => {
  const ESCALATION: RaisedLabel = {
    kind: "escalation",
    number: anEscalationNumber(12),
  };
  const TROUBLE: RaisedLabel = {
    kind: "trouble",
    number: aTroubleNumber(12),
  };

  it("is spelled one way for the program, one for the person", () => {
    expect([ESCALATION, TROUBLE].map(raisedRef)).toEqual(["!12", "trouble 12"]);
    expect([ESCALATION, TROUBLE].map(raisedMark)).toEqual([
      "!12",
      "困りごと 12",
    ]);
  });

  it("is read back from its spelling; a number alone names neither", () => {
    for (const one of [ESCALATION, TROUBLE])
      expect(readRaised(raisedRef(one))).toEqual(one);
    for (const text of ["12", "#12", "%12", "!0", "!", "trouble x", "!12 a"])
      expect(readRaised(text), text).toBeUndefined();
  });

  it("is read from what is typed where one of the two is meant, never the other", () => {
    for (const text of ["12", " 12", "#12", "!12", "E12", "e12", "esc=12"])
      expect(readRaised(text, "escalation"), text).toEqual(ESCALATION);
    for (const text of ["12", "trouble 12"])
      expect(readRaised(text, "trouble"), text).toEqual(TROUBLE);
    expect(readRaised("trouble 12", "escalation")).toBeUndefined();
    expect(readRaised("!12", "trouble")).toBeUndefined();
    for (const text of ["%12", "x12", "0"])
      expect(readRaised(text, "escalation"), text).toBeUndefined();
    expect(readRaised("0", "trouble")).toBeUndefined();
  });
});
