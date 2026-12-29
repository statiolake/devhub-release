import { describe, expect, it } from "vitest";
import { anAgentId } from "./ids.testKit.js";
import { groupingOf, type GroupRoster } from "./grouping.js";

const agent = (name: string) => ({
  agentId: anAgentId(name.slice(0, 1)),
  name,
});
const roster = (
  members: readonly string[],
  others: readonly string[],
): GroupRoster => ({
  members: members.map(agent),
  others: [...others.map(agent), { ...agent("tui"), refusal: "読めません。" }],
});

describe("what putting two Agents together does", () => {
  it("makes a group of the two while nobody is in it, the one that was there first", () => {
    expect(
      groupingOf(
        roster([], ["writer", "reviewer"]),
        anAgentId("w"),
        anAgentId("r"),
      ),
    ).toEqual({
      kind: "joins",
      joining: [agent("reviewer"), agent("writer")],
      says: "グループにする: reviewer と writer",
      done: "reviewer と writer をグループにしました。",
    });
  });

  it("brings in the one who is not in the group, whichever is dragged, and says who is there", () => {
    const some = roster(["reviewer", "critic"], ["writer"]);
    const joined = {
      kind: "joins",
      joining: [agent("writer")],
      says: "グループに入れる: writer",
      more: "いまのメンバー: reviewer、critic",
      done: "writer をグループに入れました。",
    };
    expect(groupingOf(some, anAgentId("w"), anAgentId("r"))).toEqual(joined);
    expect(groupingOf(some, anAgentId("r"), anAgentId("w"))).toEqual(joined);
    expect(groupingOf(some, anAgentId("w"), undefined)).toEqual(joined);
  });

  it("says that the two join the ones who are there: a Workspace has one group", () => {
    expect(
      groupingOf(
        roster(["critic"], ["writer", "reviewer"]),
        anAgentId("w"),
        anAgentId("r"),
      ),
    ).toMatchObject({
      says: "グループに入れる: reviewer と writer",
      more: "いまのメンバー: critic",
    });
  });

  it("refuses with whose reason it is", () => {
    const some = roster(["reviewer", "critic"], ["writer"]);
    const why = (id: string, onto: string | undefined) => {
      const grouping = groupingOf(
        some,
        anAgentId(id),
        onto === undefined ? undefined : anAgentId(onto),
      );
      return grouping.kind === "refused" ? grouping.reason : undefined;
    };
    expect(why("t", "r")).toBe("tui: 読めません。");
    expect(why("w", "t")).toBe("tui: 読めません。");
    expect(why("r", "c")).toBe(
      "critic と reviewer は、もう同じグループにいます。",
    );
    expect(why("r", undefined)).toBe("reviewer は、もうこのグループにいます。");
    // Another Workspace's, or one that has ended.
    expect(why("x", "r")).toContain(
      "このワークスペースのエージェントではありません",
    );
  });
});
