/**
 * The language servers' packages that could not be installed, as one alert for
 * every Workspace (`docs/language-servers.md`): a package is DevHub's,
 * installed once for all of them.
 *
 * It goes when every server that wanted a package has it, or no open Workspace
 * wants it.
 */

import type { WorkspaceId } from "../../model/ids.js";
import {
	packagesCondition,
	type SettingsProblem,
} from "../../model/settingsProblems.js";
import { retryAction } from "./noticeBoard.js";
import type { Notices } from "./notices.js";

const KEY = "language-server-packages";

interface FailedPackagesPorts {
	readonly notices: Pick<Notices, "standing">;
	installAgain(): Promise<void>;
}

export class FailedPackages {
	readonly #ports: FailedPackagesPorts;
	readonly #failed = new Map<WorkspaceId, readonly SettingsProblem[]>();

	constructor(ports: FailedPackagesPorts) {
		this.#ports = ports;
	}

	/** None takes back what was said of `workspace`. */
	of(workspaceId: WorkspaceId, problems: readonly SettingsProblem[]): void {
		if (problems.length === 0) {
			if (!this.#failed.delete(workspaceId)) return;
		} else this.#failed.set(workspaceId, problems);
		this.#say();
	}

	#say(): void {
		const words = packagesCondition([...this.#failed.values()].flat());
		this.#ports.notices.standing(
			KEY,
			words === undefined
				? []
				: [{ key: KEY, ...words, actions: [this.#again] }],
		);
	}

	/**
	 * The alert goes as the button is pressed, so one that comes back is the
	 * new attempt's answer, also when it failed for the same reason.
	 */
	readonly #again = retryAction(async () => {
		this.#ports.notices.standing(KEY, []);
		await this.#ports.installAgain();
		this.#say();
	});
}
