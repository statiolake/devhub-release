/**
 * The import sheet's sites: cookies grouped by registrable domain, and
 * banking, mail and sign-in sites starting unchecked.
 */

import { describe, expect, it } from "vitest";
import {
  cookieSiteRows,
  importOffer,
  initiallyChecked,
  cookieRowKey,
  sensitiveKindOf,
  siteOf,
} from "./cookieSites.js";

describe("the site a cookie belongs to", () => {
  it("is the last two labels, without the leading dot", () => {
    expect(siteOf(".github.com")).toBe("github.com");
    expect(siteOf("api.GitHub.com")).toBe("github.com");
    expect(siteOf("example.com")).toBe("example.com");
  });

  it("keeps three labels under a country's generic second level", () => {
    expect(siteOf(".www.example.co.jp")).toBe("example.co.jp");
    expect(siteOf("shop.example.com.au")).toBe("example.com.au");
    // `io` is not generic: a two-letter label under it is a name.
    expect(siteOf("app.ab.io")).toBe("ab.io");
  });

  it("keeps three labels under a host shared between people", () => {
    expect(siteOf("someone.github.io")).toBe("someone.github.io");
    expect(siteOf("a.b.vercel.app")).toBe("b.vercel.app");
  });

  it("leaves an address or a single label as it is", () => {
    expect(siteOf("localhost")).toBe("localhost");
    expect(siteOf("127.0.0.1")).toBe("127.0.0.1");
    expect(siteOf("[::1]")).toBe("[::1]");
  });
});

describe("what starts unchecked", () => {
  it("names identity providers by the domain their session is on", () => {
    // Google's and Microsoft's sign-in live on the parent domain, so
    // Gmail's session is google.com's.
    expect(sensitiveKindOf(siteOf("mail.google.com"))).toBe("identity");
    expect(sensitiveKindOf(siteOf(".google.com"))).toBe("identity");
    expect(sensitiveKindOf(siteOf("login.microsoftonline.com"))).toBe(
      "identity",
    );
    expect(sensitiveKindOf(siteOf("acme.okta.com"))).toBe("identity");
  });

  it("names mail and banks, and a bank by `bank` in its name", () => {
    expect(sensitiveKindOf("gmail.com")).toBe("mail");
    expect(sensitiveKindOf(siteOf("outlook.office.com"))).toBe("mail");
    expect(sensitiveKindOf("paypal.com")).toBe("bank");
    expect(sensitiveKindOf(siteOf("www.mizuhobank.co.jp"))).toBe("bank");
    expect(sensitiveKindOf(siteOf("direct.rakuten-bank.co.jp"))).toBe("bank");
  });

  it("leaves a developer's sites checked", () => {
    for (const site of ["github.com", "atlassian.net", "vercel.com"]) {
      expect(sensitiveKindOf(site)).toBeUndefined();
    }
  });
});

describe("the sheet's rows", () => {
  it("counts each site's cookies and passwords, in name order, and checks each kind the ordinary ones have", () => {
    const rows = cookieSiteRows(
      [
        ".github.com",
        "github.com",
        "accounts.google.com",
        ".google.com",
        "example.co.jp",
      ],
      ["github.com", "accounts.google.com", "console.example.test"],
    );
    expect(rows).toEqual([
      { site: "example.co.jp", cookies: 1, passwords: 0 },
      { site: "example.test", cookies: 0, passwords: 1 },
      { site: "github.com", cookies: 2, passwords: 1 },
      { site: "google.com", cookies: 2, passwords: 1, sensitive: "identity" },
    ]);
    expect(initiallyChecked(rows)).toEqual({
      cookies: ["example.co.jp", "github.com"],
      passwords: ["example.test", "github.com"],
      replace: [],
    });
  });

  it("have a password that would replace DevHub's apart, after its site, and never checked", () => {
    const alice = {
      ref: "devhub://web/example.test-1",
      host: "console.example.test",
      user: "alice",
    };
    // One on a site with nothing else to bring in is there alone.
    const bob = { ref: "devhub://web/b", host: "example.org", user: "bob" };
    const rows = cookieSiteRows(
      ["example.test"],
      ["app.example.test"],
      [alice, bob],
    );
    expect(rows).toEqual([
      { site: "example.org", cookies: 0, passwords: 1, replaces: bob },
      { site: "example.test", cookies: 1, passwords: 1 },
      { site: "example.test", cookies: 0, passwords: 1, replaces: alice },
    ]);
    expect(new Set(rows.map(cookieRowKey)).size).toBe(3);
    expect(importOffer(rows)).toEqual({
      cookies: ["example.test"],
      passwords: ["example.test"],
      replace: [bob.ref, alice.ref],
    });
    expect(initiallyChecked(rows).replace).toEqual([]);
  });
});
