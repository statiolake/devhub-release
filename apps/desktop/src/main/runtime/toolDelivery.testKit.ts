import type { HostTool, ToolDelivery } from "./toolDelivery.js";

/** For a machine nothing is delivered to: asked for, it refuses. */
export const noDelivery = (tool: HostTool): ToolDelivery => ({
	tool,
	version: "0",
	directory: `.devhub-server/${tool}`,
	tarball: () => Promise.reject(new Error(`no ${tool} is delivered here`)),
});
