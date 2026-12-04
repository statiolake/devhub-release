import { describe, expect, it } from "vitest";
import { hasTopLevelKey, jsonTopLevelKeys, yamlTopLevelKeys } from "./keys.js";

const KEYS = ["openapi", "swagger"];

describe("the top-level key test", () => {
  it("finds a YAML key at column 0, bare or quoted", () => {
    expect(hasTopLevelKey("openapi: 3.1.0\ninfo:\n  title: x\n", KEYS)).toBe(
      true,
    );
    expect(hasTopLevelKey('"swagger": "2.0"\n', KEYS)).toBe(true);
    expect(hasTopLevelKey("'openapi' : 3.0.3\n", KEYS)).toBe(true);
    expect(hasTopLevelKey("# a comment\n---\nswagger: '2.0'\n", KEYS)).toBe(
      true,
    );
    expect(hasTopLevelKey("﻿openapi: 3.0.0\n", KEYS)).toBe(true);
  });

  it("does not take a nested key, a longer key or a value", () => {
    expect(hasTopLevelKey("info:\n  openapi: 3\n", KEYS)).toBe(false);
    expect(hasTopLevelKey("openapiVersion: 3\n", KEYS)).toBe(false);
    expect(hasTopLevelKey("name: openapi\n", KEYS)).toBe(false);
    expect(hasTopLevelKey("- openapi: 3\n", KEYS)).toBe(false);
    expect(hasTopLevelKey("openapi:x\n", KEYS)).toBe(false);
    expect(hasTopLevelKey("", KEYS)).toBe(false);
  });

  it("finds a JSON key at depth 1 in any order, and not deeper", () => {
    expect(
      hasTopLevelKey('{"info":{"title":"x"},"openapi":"3.0.0"}', KEYS),
    ).toBe(true);
    expect(hasTopLevelKey('  {\n  "swagger" : "2.0"\n}', KEYS)).toBe(true);
    expect(hasTopLevelKey('{"info":{"openapi":"3"}}', KEYS)).toBe(false);
    expect(hasTopLevelKey('{"name":"openapi"}', KEYS)).toBe(false);
    expect(hasTopLevelKey('{"a":["openapi",{"openapi":1}]}', KEYS)).toBe(false);
    expect(jsonTopLevelKeys('{"a\\"b":1,"c":{"d":2},"e":3}')).toEqual([
      'a"b',
      "c",
      "e",
    ]);
  });

  it("stops where the head is cut", () => {
    expect(jsonTopLevelKeys('{"info":{"title":"a long')).toEqual(["info"]);
    expect(yamlTopLevelKeys("info:\n  x: 1\nopen")).toEqual(["info"]);
  });
});
