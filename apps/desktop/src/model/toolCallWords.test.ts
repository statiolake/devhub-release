import { describe, expect, it } from "vitest";
import { toolCallLine, toolCallWords } from "./toolCallWords.js";

const CWD = "/home/user/app";

describe("a tool call's title, to the person", () => {
  it("says the file it is given from the Agent's folder, and keeps the path it stands for", () => {
    const path = `${CWD}/src/a.ts`;
    const call = {
      title: { verb: "Edit", target: path },
      target: { text: path, as: "path" as const },
    };
    expect(toolCallWords(call, `${CWD}/`)).toEqual({
      verb: "Edit",
      target: "src/a.ts",
      path,
    });
    expect(toolCallLine(call, CWD)).toBe("Edit: a.ts — src");
    // Outside the folder, or before the folder is known: whole.
    expect(toolCallWords(call, "/home/user/other").target).toBe(path);
    expect(toolCallWords(call, undefined).target).toBe(path);
    expect(toolCallLine(call, undefined)).toBe(`Edit: a.ts — ${CWD}/src`);
  });

  it("leaves a command that begins with a path as it is", () => {
    const command = `${CWD}/run.sh --all`;
    const call = {
      title: { verb: "Bash", target: command },
      target: { text: command, as: "command" as const },
    };
    expect(toolCallWords(call, CWD)).toEqual({
      verb: "Bash",
      target: command,
      path: undefined,
    });
  });

  it("is whole where it has no verb", () => {
    expect(toolCallLine({ title: { target: "Compacting" } }, CWD)).toBe(
      "Compacting",
    );
  });
});
