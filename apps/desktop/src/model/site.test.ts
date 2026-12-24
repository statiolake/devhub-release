/** What a site is: one rule for logins, touched sites, cleared data and imports. */

import { describe, expect, it } from "vitest";
import { siteOf } from "./site.js";

describe("the site of a host", () => {
  it.each([
    [".github.com", "github.com"],
    ["api.GitHub.com", "github.com"],
    ["example.com.", "example.com"],
    [".www.example.co.jp", "example.co.jp"],
    ["shop.example.com.au", "example.com.au"],
    ["app.ab.io", "ab.io"],
    // Anybody's names, not a country's second level.
    ["a.co.de", "co.de"],
    ["b.co.de", "co.de"],
    ["shop.co.fr", "co.fr"],
    // A city's names are given out one by one.
    ["www.foo.chiyoda.tokyo.jp", "foo.chiyoda.tokyo.jp"],
  ])("%s is of %s, the domain one can register", (host, site) => {
    expect(siteOf(host)).toBe(site);
  });

  it.each([
    "someone.github.io",
    "b.vercel.app",
    "a.glitch.me",
    "a.myshopify.com",
  ])("%s is one person's, under a host shared between people", (host) => {
    expect(siteOf(host)).toBe(host);
    expect(siteOf(`www.${host}`)).toBe(host);
  });

  it.each(["localhost", "127.0.0.1", "[::1]", "glitch.me", "co.jp", ""])(
    "%j is its own",
    (host) => {
      expect(siteOf(host)).toBe(host);
    },
  );
});
