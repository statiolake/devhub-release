import { describe, expect, it } from "vitest";
import {
  isLocalName,
  isLoopback,
  isTailscaleAddress,
  isWebHost,
} from "./webHost.js";

describe("the addresses the page for a phone may be served on", () => {
  it("knows Tailscale's ranges to their edges", () => {
    for (const address of [
      "100.64.0.0",
      "100.127.255.255",
      "fd7a:115c:a1e0::1",
      "fd7a:115c:a1e0:ffff::1",
      "FD7A:115C:A1E0:0:0:0:0:1",
    ])
      expect(isTailscaleAddress(address), address).toBe(true);
    for (const address of [
      "100.63.255.255",
      "100.128.0.0",
      "fd7a:115c:a1e1::1",
      "fd7a:115c:a1df:ffff::1",
    ])
      expect(isTailscaleAddress(address), address).toBe(false);
  });

  it("knows the loopback", () => {
    for (const address of [
      "127.0.0.1",
      "127.255.255.255",
      "::1",
      "0:0:0:0:0:0:0:1",
    ])
      expect(isLoopback(address), address).toBe(true);
    for (const address of ["128.0.0.1", "::2", "localhost"])
      expect(isLoopback(address), address).toBe(false);
  });

  it("takes no wider address, no name, and nothing written another way", () => {
    for (const value of [
      "0.0.0.0",
      "::",
      "::ffff:0.0.0.0",
      "::ffff:192.168.1.20",
      "::ffff:127.0.0.1",
      "192.168.1.20",
      "10.0.0.5",
      "203.0.113.7",
      "2001:db8::20",
      "fe80::1%en0",
      "fd00::20",
      "localhost",
      "box.example.com",
      "100.64.1",
      "100.64.0.256",
      "127.0.0.01",
      "::1]:80/[",
      "0",
      " 127.0.0.1",
      "127.0.0.1:8787",
      "",
    ])
      expect(isWebHost(value), value).toBe(false);
  });
});

it("takes localhost and what is under it for this machine, and no name that only looks like it", () => {
  for (const name of ["localhost", "localhost.", "app.localhost"])
    expect(isLocalName(name), name).toBe(true);
  for (const name of [
    "evillocalhost",
    "my-localhost",
    "localhost.example.com",
    "localhost..",
  ])
    expect(isLocalName(name), name).toBe(false);
});
