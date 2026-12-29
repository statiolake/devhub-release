/**
 * The containers one Workspace's browser has its tabs in (`docs/browser.md`,
 * "The browser"), by number: container 0 is the full session (DevHub's kept
 * profile); 1, 2, 3 … are in-memory profiles of their own
 * (`BrowserContainer`). Makes each one, once, and its profile; what may be
 * done in one is `model/browserContainer.ts`'s.
 */

import type { AgentId } from "../../model/ids.js";
import {
	ownerOf,
	type BrowserContainer,
	keeps,
} from "../../model/browserContainer.js";
import type { BrowserProfiles } from "./browserProfiles.js";

/** A profile tabs are made in: the session, and the partition that names it. */
export interface BrowserProfile {
	readonly session: Electron.Session;
	readonly partition: string;
}

export interface TabContainersPorts {
	/** The kept profile: the full session's. */
	readonly profile: BrowserProfile;
	/** The in-memory profile of secret container `container` (1, 2, 3 …). */
	incognitoProfile(container: number): BrowserProfile;
	/**
	 * The profile of the local folder at real path `root`, which serves
	 * `file:` inside it and nothing else (`localFiles.ts`).
	 */
	readonly localProfile: BrowserProfiles["folder"];
}

export class TabContainers {
	/** Each container there is but the full session, by number, and its in-memory profile once a tab went in it. */
	private readonly made = new Map<
		number,
		{ readonly container: BrowserContainer; profile?: BrowserProfile }
	>();

	constructor(private readonly ports: TabContainersPorts) {}

	/** The profile of `container`, made the first time a tab goes in it. */
	profileOf(container: BrowserContainer): BrowserProfile {
		if (keeps(container)) return this.ports.profile;
		const made = this.made.get(container.number);
		if (made?.container !== container)
			throw new Error(
				`container ${String(container.number)} is gone, or another browser's`,
			);
		made.profile ??=
			container.kind === "local"
				? this.ports.localProfile(container.folder)
				: this.ports.incognitoProfile(container.number);
		return made.profile;
	}

	/** A new secret container of the person's. */
	fresh(): BrowserContainer {
		return this.make({ kind: "secret", number: this.free() });
	}

	/** The container of the folder at real path `folder`: the one its pages are in already, else a new one. */
	ofFolder(folder: string): BrowserContainer {
		return (
			this.all().find((one) => one.kind === "local" && one.folder === folder) ??
			this.make({ kind: "local", number: this.free(), folder })
		);
	}

	/** An Agent's container of that name: the one it has, else a new one. */
	named(agent: AgentId, name: string): BrowserContainer {
		return (
			this.ofAgent(agent).find((one) => one.of?.name === name) ??
			this.make({ kind: "secret", number: this.free(), of: { agent, name } })
		);
	}

	/** An Agent's container of its own, new, by the smallest of 1, 2, 3 … that names none of its. */
	freshOf(agent: AgentId): BrowserContainer {
		const used = new Set(this.ofAgent(agent).map((one) => one.of?.name));
		let n = 1;
		while (used.has(String(n))) n += 1;
		return this.named(agent, String(n));
	}

	/** Every container of the Agent's. */
	ofAgent(
		agent: AgentId,
	): readonly Extract<BrowserContainer, { readonly kind: "secret" }>[] {
		return this.all().filter(
			(one) => one.kind === "secret" && ownerOf(one) === agent,
		) as Extract<BrowserContainer, { readonly kind: "secret" }>[];
	}

	/** `container` is gone: its number is free again, and its next profile a new one. */
	release(container: BrowserContainer): void {
		this.made.delete(container.number);
	}

	private all(): readonly BrowserContainer[] {
		return [...this.made.values()].map((one) => one.container);
	}

	private make<Made extends BrowserContainer>(container: Made): Made {
		this.made.set(container.number, { container });
		return container;
	}

	/** The smallest number no container has. */
	private free(): number {
		let n = 1;
		while (this.made.has(n)) n += 1;
		return n;
	}
}
