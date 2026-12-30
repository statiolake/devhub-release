import { anExtension } from "../ids.testKit.js";
import type { ExtensionStatus } from "./status.js";

export const anExtensionStatus = (
  over: Partial<ExtensionStatus> = {},
): ExtensionStatus => ({
  repository: anExtension("me/docker.devhub"),
  state: "installed",
  version: "v1.0.0",
  enabled: true,
  problems: [],
  ...over,
});
