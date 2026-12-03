import { describe, expect, it } from "vitest";
import { configDocument, interpretConfig } from "./config.js";
import {
  parseProjectWorkflows,
  primaryEntryPoint,
  readWorkflow,
  workflowEntries,
} from "./projectWorkflow.js";

const definition = {
  "acme/7": [
    {
      name: "closed",
      work: "complete",
      when: [{ fact: "issue.state", equals: "closed" }],
    },
    {
      name: "author",
      work: "active",
      when: [
        { fact: "issue.state", equals: "open" },
        { fact: "issue.lane", equals: "Consideration" },
        { fact: "issue.assigned_to_me", equals: true },
        { fact: "pull.authored_by_me", equals: true },
      ],
    },
    {
      name: "reader",
      work: "active",
      primary_entry_point: true,
      entry: { lane: "Consideration", assign_to_me: true },
      when: [
        { fact: "issue.state", equals: "open" },
        { fact: "issue.lane", equals: "Consideration" },
        { fact: "issue.assigned_to_me", equals: true },
        { fact: "pull.authored_by_me", equals: false },
      ],
    },
  ],
};
const workflows = parseProjectWorkflows(definition, (path) => {
  throw new Error(path);
});
const states = workflows["acme/7"]!;

describe("Project workflow snapshots", () => {
  it("can be completed from one reading, regardless of previous work", () => {
    expect(readWorkflow(states, { "issue.state": "closed" })).toMatchObject({
      kind: "matched",
      state: { name: "closed" },
    });
  });

  it("distinguishes two roles in one lane and does not guess when the role is unread", () => {
    const facts = {
      "issue.state": "open",
      "issue.lane": "Consideration",
      "issue.assigned_to_me": true,
    } as const;
    expect(readWorkflow(states, facts)).toEqual({ kind: "unread" });
    expect(
      readWorkflow(states, { ...facts, "pull.authored_by_me": true }),
    ).toMatchObject({
      kind: "matched",
      state: { name: "author" },
    });
    expect(
      readWorkflow(states, { ...facts, "pull.authored_by_me": false }),
    ).toMatchObject({
      kind: "matched",
      state: { name: "reader" },
    });
  });

  it("only offers declared entries whose adjustments make the entire state true", () => {
    const facts = {
      "issue.state": "open",
      "issue.lane": "Inbox",
      "issue.assigned": false,
      "issue.assigned_to_me": false,
      "pull.authored_by_me": false,
    } as const;
    expect(workflowEntries(states, facts).map((one) => one.name)).toEqual([
      "reader",
    ]);
    expect(
      workflowEntries(states, { ...facts, "pull.authored_by_me": true }),
    ).toEqual([]);
    expect(
      workflowEntries(states, { ...facts, "issue.assigned": true }),
    ).toEqual([]);
  });

  it("keeps ambiguity explicit and round-trips a named entry in settings", () => {
    const config = interpretConfig({
      version: 4,
      orchestrator: { github: { projects: ["acme/7"], workflows: definition } },
    });
    expect(
      interpretConfig(configDocument(config)).orchestrator.github.workflows,
    ).toEqual(workflows);
    const closed = states[0]!;
    expect(
      readWorkflow([closed, { ...closed, name: "another" }], {
        "issue.state": "closed",
      }),
    ).toMatchObject({
      kind: "ambiguous",
      candidates: [{ name: "closed" }, { name: "another" }],
    });
  });
});

describe("the primary entry point", () => {
  const parse = (value: unknown) =>
    parseProjectWorkflows(value, (path) => {
      throw new Error(path);
    });
  const [closed, author, reader] = definition["acme/7"];
  const { primary_entry_point: _primary, ...plainReader } = reader!;

  it("is the one state marked primary_entry_point, kept through the settings", () => {
    expect(primaryEntryPoint(states)?.name).toBe("reader");
    const config = interpretConfig({
      version: 4,
      orchestrator: { github: { projects: ["acme/7"], workflows: definition } },
    });
    expect(configDocument(config)).toMatchObject({
      orchestrator: {
        github: {
          workflows: {
            "acme/7": [{}, {}, { name: "reader", primary_entry_point: true }],
          },
        },
      },
    });
  });

  it("is refused when a workflow has none, or more than one", () => {
    expect(() => parse({ "acme/7": [closed, author, plainReader] })).toThrow(
      "acme/7.primary_entry_point",
    );
    expect(() =>
      parse({
        "acme/7": [
          closed,
          {
            ...author,
            entry: { assign_to_me: true },
            primary_entry_point: true,
          },
          reader,
        ],
      }),
    ).toThrow("acme/7.primary_entry_point");
  });

  it("is refused on a state without an entry, or when it is not true", () => {
    expect(() =>
      parse({
        "acme/7": [
          closed,
          { ...author, primary_entry_point: true },
          plainReader,
        ],
      }),
    ).toThrow("acme/7[1].primary_entry_point");
    expect(() =>
      parse({
        "acme/7": [closed, author, { ...reader, primary_entry_point: false }],
      }),
    ).toThrow("acme/7[2].primary_entry_point");
  });

  it("is refused on load with the rule said", () => {
    expect(() =>
      interpretConfig({
        version: 4,
        orchestrator: {
          github: {
            projects: ["acme/7"],
            workflows: { "acme/7": [closed, author, plainReader] },
          },
        },
      }),
    ).toThrow(
      /orchestrator\.github\.workflows\.acme\/7\.primary_entry_point: each Project workflow marks exactly one state primary_entry_point = true/u,
    );
  });
});
