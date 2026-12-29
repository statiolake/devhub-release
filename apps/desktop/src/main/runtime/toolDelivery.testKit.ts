/** The programs DevHub delivers, for tests of a machine nothing is delivered to. */

import type { HostTool, ToolDelivery } from "./toolDelivery.js";

/** `tool`, which nothing here may ask for. */
export const noDelivery = (tool: HostTool): ToolDelivery => ({
	tool,
	version: "0",
	directory: `.devhub-server/${tool}`,
	tarball: () => Promise.reject(new Error(`no ${tool} is delivered here`)),
});
