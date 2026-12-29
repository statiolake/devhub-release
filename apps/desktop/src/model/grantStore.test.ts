import { describe, expect, it } from "vitest";

import type { AgentGrant, TerminalGrant } from "./grants.js";
import { GrantStore } from "./grantStore.js";

describe("GrantStore", () => {
  it("a holder the person has not set follows the default as it is now", () => {
    let defaults: readonly TerminalGrant[] = ["read", "type"];
    const store = new GrantStore<TerminalGrant, string>({
      defaults: () => defaults,
    });
    expect(store.grants("r1")).toEqual(["read", "type"]);
    defaults = [];
    expect(store.grants("r1")).toEqual([]);
    expect(store.defaults()).toEqual([]);
  });

  it("what the person gave or took on a holder is over the settings as they are now, and no other holder's", () => {
    let defaults: readonly AgentGrant[] = ["private", "ssh"];
    const changed: unknown[] = [];
    const store = new GrantStore<AgentGrant, string>({
      defaults: () => defaults,
      changed: (...change) => changed.push(change),
    });
    store.set("a1", "full_session", true);
    store.set("a1", "private", false);
    expect(store.grants("a1")).toEqual(["full_session", "ssh"]);
    expect(store.held("a1")).toEqual({
      on: ["full_session", "ssh"],
      here: ["full_session", "private"],
    });
    expect(changed).toEqual([
      ["a1", ["private", "ssh"], ["full_session", "private", "ssh"]],
      ["a1", ["full_session", "private", "ssh"], ["full_session", "ssh"]],
    ]);
    // Taken out of the settings: gone, though the person set others there.
    defaults = ["private"];
    expect(store.grants("a1")).toEqual(["full_session"]);
    // Added to them: there at once, and never what was taken here.
    defaults = ["private", "fill_logins"];
    expect(store.grants("a1")).toEqual(["full_session", "fill_logins"]);
    expect(store.grants("a2")).toEqual(["private", "fill_logins"]);
    expect(store.here("a2")).toEqual([]);
    // What it held by other settings is asked by them.
    expect(store.grants("a1", ["ssh"])).toEqual(["full_session", "ssh"]);
  });

  it("a grant set to what the settings say is the settings' again", () => {
    let defaults: readonly AgentGrant[] = ["private"];
    const changed: string[] = [];
    const store = new GrantStore<AgentGrant, string>({
      defaults: () => defaults,
      changed: (holder) => changed.push(holder),
    });
    store.set("a1", "private", true);
    expect(changed).toEqual([]);
    expect(store.here("a1")).toEqual([]);
    store.set("a1", "private", false);
    store.set("a1", "private", true);
    expect(store.here("a1")).toEqual([]);
    defaults = [];
    expect(store.grants("a1")).toEqual([]);
  });

  it("a grant given here stays given when the settings give it for a while", () => {
    let defaults: readonly AgentGrant[] = [];
    const changed: string[] = [];
    const store = new GrantStore<AgentGrant, string>({
      defaults: () => defaults,
      changed: (holder) => changed.push(holder),
    });
    store.set("a1", "ssh", true);
    defaults = ["ssh"];
    expect(store.here("a1")).toEqual(["ssh"]);
    // Whose word it is changed, though not what is held: told.
    store.set("a1", "ssh", true);
    expect(changed).toEqual(["a1", "a1"]);
    expect(store.here("a1")).toEqual([]);
    defaults = [];
    expect(store.grants("a1")).toEqual([]);
    store.set("a1", "ssh", true);
    defaults = ["ssh"];
    defaults = [];
    expect(store.grants("a1")).toEqual(["ssh"]);
  });

  it("puts a holder back to the settings whole", () => {
    const store = new GrantStore<AgentGrant, string>({
      defaults: () => ["private"],
    });
    store.set("a1", "private", false);
    store.set("a1", "ssh", true);
    store.reset("a1");
    expect(store.grants("a1")).toEqual(["private"]);
    expect(store.here("a1")).toEqual([]);
  });

  it("keeps the list's order whatever the order of the checks", () => {
    const store = new GrantStore<TerminalGrant, string>({ defaults: () => [] });
    store.set("r1", "run", true);
    store.set("r1", "read", true);
    expect(store.grants("r1")).toEqual(["read", "run"]);
    store.set("r1", "read", false);
    expect(store.grants("r1")).toEqual(["run"]);
  });

  it("a holder that is gone is at the default again", () => {
    const store = new GrantStore<TerminalGrant, string>({
      defaults: () => ["read"],
    });
    store.set("r1", "read", false);
    expect(store.grants("r1")).toEqual([]);
    store.forget("r1");
    expect(store.grants("r1")).toEqual(["read"]);
  });

  it("only the holders there are now keep a choice: one that is not among them is at the default when it comes back", () => {
    const store = new GrantStore<TerminalGrant, string>({
      defaults: () => ["read", "type"],
    });
    store.set("r1", "run", true);
    store.set("r2", "read", false);
    store.keepOnly(new Set(["r2", "r3"]));
    expect(store.grants("r1")).toEqual(["read", "type"]);
    expect(store.grants("r2")).toEqual(["type"]);
    store.keepOnly(new Set());
    expect(store.grants("r2")).toEqual(["read", "type"]);
  });
});
