/**
 * The containers one Workspace's browser has its tabs in, by number, and the
 * profile of each. 0 is the full session; 1, 2, 3 … are in-memory profiles of
 * their own. What may be done in one is `model/browserContainer.ts`'s to say.
 */

import type { AgentId } from "../../model/ids.js";
import {
	ownerOf,
	type BrowserContainer,
	keeps,
} from "../../model/browserContainer.js";
import type { BrowserProfiles } from "./browserProfiles.js";

export interface BrowserProfile {
	readonly session: Electron.Session;
	readonly partition: string;
}

export interface TabContainersPorts {
	readonly profile: BrowserProfile;
	/** `container`: 1, 2, 3 … */
	incognitoProfile(container: number): BrowserProfile;
	readonly localProfile: BrowserProfiles["folder"];
}

export class TabContainers {
	/**
	 * By number: each but the full session, with its profile once a tab went in
	 * it.
	 */
	private readonly made = new Map<
		number,
		{
			readonly container: BrowserContainer;
			readonly gone: AbortController;
			profile?: BrowserProfile;
		}
	>();

	constructor(private readonly ports: TabContainersPorts) {}

	/** Made the first time a tab goes in it. */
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

	/** Of the person's. */
	fresh(): BrowserContainer {
		return this.make({ kind: "secret", number: this.free() });
	}

	/**
	 * `folder`: its real path. The container its pages are in already, else a new
	 * one.
	 */
	ofFolder(folder: string): BrowserContainer {
		return (
			this.all().find((one) => one.kind === "local" && one.folder === folder) ??
			this.make({ kind: "local", number: this.free(), folder })
		);
	}

	/** The one the Agent has, else a new one. */
	named(agentId: AgentId, name: string): BrowserContainer {
		return (
			this.ofAgent(agentId).find((one) => one.of?.name === name) ??
			this.make({ kind: "secret", number: this.free(), of: { agentId, name } })
		);
	}

	/** A new one, by the smallest of 1, 2, 3 … that names none of the Agent's. */
	freshOf(agentId: AgentId): BrowserContainer {
		const used = new Set(this.ofAgent(agentId).map((one) => one.of?.name));
		let n = 1;
		while (used.has(String(n))) n += 1;
		return this.named(agentId, String(n));
	}

	ofAgent(
		agentId: AgentId,
	): readonly Extract<BrowserContainer, { readonly kind: "secret" }>[] {
		return this.all().filter(
			(one) => one.kind === "secret" && ownerOf(one) === agentId,
		) as Extract<BrowserContainer, { readonly kind: "secret" }>[];
	}

	/** Its number is free again, and that number's next profile a new one. */
	release(container: BrowserContainer): void {
		const made = this.made.get(container.number);
		if (made?.container !== container) return;
		this.made.delete(container.number);
		made.gone.abort();
	}

	/** Aborts as `container` goes; undefined: it is kept. */
	gone(container: BrowserContainer): AbortSignal | undefined {
		if (keeps(container)) return undefined;
		const made = this.made.get(container.number);
		return made?.container === container
			? made.gone.signal
			: AbortSignal.abort();
	}

	private all(): readonly BrowserContainer[] {
		return [...this.made.values()].map((one) => one.container);
	}

	private make<Made extends BrowserContainer>(container: Made): Made {
		this.made.set(container.number, { container, gone: new AbortController() });
		return container;
	}

	/** The smallest. */
	private free(): number {
		let n = 1;
		while (this.made.has(n)) n += 1;
		return n;
	}
}
