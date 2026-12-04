// The harness starts DevHub on an allowlisted environment: nothing of the
// host's secrets or enclosing session reaches the app, its terminals or an
// Agent CLI.
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript, no declarations
import { environment } from "./app.mjs";

const paths = {
  home: "/scratch/home",
  config: "/scratch/config",
  state: "/scratch/state",
  tmux: "/scratch/tmux",
};

describe("the harness environment", () => {
  const env: Record<string, string> = environment(paths, {
    PATH: "/usr/bin",
    DISPLAY: ":99",
    HTTPS_PROXY: "http://proxy:3128",
    no_proxy: "localhost",
    NODE_EXTRA_CA_CERTS: "/ca.crt",
    GH_TOKEN: "secret",
    GITHUB_TOKEN: "secret",
    AWS_SECRET_ACCESS_KEY: "secret",
    CLOUDSDK_AUTH_ACCESS_TOKEN: "secret",
    ANTHROPIC_API_KEY: "secret",
    TMUX: "/tmp/tmux-0/default,1,0",
    HOME: "/root",
    XDG_CONFIG_HOME: "/root/.config",
  });

  it("passes what the app needs to run", () => {
    expect(env["PATH"]).toBe("/usr/bin");
    expect(env["DISPLAY"]).toBe(":99");
    expect(env["HTTPS_PROXY"]).toBe("http://proxy:3128");
    expect(env["no_proxy"]).toBe("localhost");
    expect(env["NODE_EXTRA_CA_CERTS"]).toBe("/ca.crt");
  });

  it("drops everything else", () => {
    for (const name of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "AWS_SECRET_ACCESS_KEY",
      "CLOUDSDK_AUTH_ACCESS_TOKEN",
      "ANTHROPIC_API_KEY",
      "TMUX",
    ])
      expect(env).not.toHaveProperty(name);
  });

  it("moves HOME, XDG and tmux into the scratch directory", () => {
    expect(env["HOME"]).toBe("/scratch/home");
    expect(env["XDG_CONFIG_HOME"]).toBe("/scratch/config");
    expect(env["TMUX_TMPDIR"]).toBe("/scratch/tmux");
  });
});
