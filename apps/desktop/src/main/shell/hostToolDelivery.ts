/** The tools DevHub carries to a host, as this app has them. */

import { deliveredDirectory } from "../runtime/machineHome.js";
import {
	type ToolDelivery,
	bundledHostTool,
	type HostTool,
} from "../runtime/toolDelivery.js";
import { HOST_TOOLS } from "./appRoot.js";

/**
 * One of the tools DevHub installs on a host, from the app's own
 * `out/host-tools` (`scripts/fetch-binaries.mjs`): nothing is downloaded.
 */
export function hostToolDelivery(tool: HostTool): ToolDelivery {
	return bundledHostTool(tool, deliveredDirectory(tool), HOST_TOOLS);
}
