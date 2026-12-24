import { describe, expect, it } from "vitest";
import { parseConfig } from "../config.js";
import { fileOf, codeOf, MINIMAL, settings } from "../config.testKit.js";

describe("[browser]", () => {
  it("defaults to no grant: Agents get nothing until the person says", () => {
    expect(parseConfig(MINIMAL).browser).toEqual({
      agent_access: [],
      sleep_minutes: 60,
    });
  });

  it("reads and writes the grants, in their own order, each once", () => {
    const config = parseConfig(
      settings(
        '[browser]\nagent_access = ["send_files", "private", "private"]\n',
      ),
    );
    expect(config.browser).toEqual({
      agent_access: ["private", "send_files"],
      sleep_minutes: 60,
    });
    expect(fileOf(config)).toContain(
      'agent_access = [ "private", "send_files" ]',
    );
  });

  it("refuses a grant it does not know, and the old mode", () => {
    expect(
      codeOf(() =>
        parseConfig(settings('[browser]\nagent_access = ["all"]\n')),
      ),
    ).toBe("invalid_type");
    expect(
      codeOf(() => parseConfig(settings('[browser]\nmode = "full"\n'))),
    ).not.toBe(undefined);
  });
});
