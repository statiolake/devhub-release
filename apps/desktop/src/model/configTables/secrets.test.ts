import { describe, expect, it } from "vitest";
import { parseConfig } from "../config.js";
import {
  fileOf,
  codeOf,
  MINIMAL,
  pathOf,
  settings,
} from "../config.testKit.js";

describe("[secrets] agent_access", () => {
  it("defaults to no grant: an Agent may not ask to hand secrets to programs until the person says", () => {
    expect(parseConfig(MINIMAL).secrets.agent_access).toEqual([]);
  });

  it("reads and writes the grants beside the browser's, each once", () => {
    const config = parseConfig(
      settings(
        '[secrets]\nagent_access = ["secrets_for_programs", "secrets_for_programs"]\n',
      ),
    );
    expect(config.secrets.agent_access).toEqual(["secrets_for_programs"]);
    expect(fileOf(config)).toContain(
      'agent_access = [ "secrets_for_programs" ]',
    );
    expect(parseConfig(fileOf(config)).secrets).toEqual(config.secrets);
  });

  it("refuses a browser grant there, and one it does not know", () => {
    for (const grant of ["private", "fill_logins", "all"])
      expect(
        pathOf(() =>
          parseConfig(settings(`[secrets]\nagent_access = ["${grant}"]\n`)),
        ),
      ).toBe("secrets.agent_access");
    expect(
      codeOf(() => parseConfig(settings("[secrets]\nagent_access = true\n"))),
    ).toBe("invalid_type");
  });
});
