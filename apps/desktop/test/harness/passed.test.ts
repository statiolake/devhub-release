// What a run of the checks may not have of whoever started it is told by
// name, whatever the name is made of.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("tells every variable a run may not have, and none it needs", () => {
  const told = execFileSync(
    process.execPath,
    [fileURLToPath(new URL("./passed.mjs", import.meta.url)), "refused"],
    {
      env: {
        PATH: process.env["PATH"],
        HOME: "/home/user",
        https_proxy: "http://proxy:3128",
        DEVHUB_TEST_WORKERS: "2",
        GH_TOKEN: "secret",
        AWS_PROFILE: "work",
        TMUX: "/tmp/tmux-0/default,1,0",
        "npm_config_//registry.example.com/:_authToken": "secret",
        DEVHUB_CONTEXT: "a pane's",
      },
    },
  );
  expect(told.toString().split("\0").sort()).toEqual([
    "",
    ".",
    "AWS_PROFILE",
    "DEVHUB_CONTEXT",
    "GH_TOKEN",
    "TMUX",
    "npm_config_//registry.example.com/:_authToken",
  ]);
});
