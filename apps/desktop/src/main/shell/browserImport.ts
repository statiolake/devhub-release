/**
 * `import_from_browser`: the sheets of it, and who they are asked of.
 *
 * What is read of the other browser and what is kept is
 * `browser/cookieImport.ts`'s. Here it is given the person: the profile they
 * choose, and the sites they pick from the ones offered, which the sheet can
 * only answer with.
 */

import {
	IMPORT_HEADING,
	type ImportChoice,
	importOffer,
} from "../../model/cookieSites.js";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { shellWindow } from "./shellWindow.js";
import {
	chromiumProfiles,
	isImportPlatform,
	readCookieStore,
	readLoginStore,
} from "../browser/chromiumStore.js";
import { planLoginImport, saveImportedLogins } from "../secrets/loginImport.js";
import { cookieKeys } from "../browser/cookieKeys.js";
import {
	importFromBrowser as runBrowserImport,
	sourceLabel,
} from "../browser/cookieImport.js";
import type { Config } from "../../model/config.js";
import type { BrowserHost } from "../browser/browserHost.js";
import type { Questions } from "../questions/questions.js";
import type { Notices } from "./notices.js";
import type { SecretsWiring } from "./secretsWiring.js";

export interface BrowserImportPorts {
	readonly config: () => Pick<Config, "credentials">;
	readonly questions: Pick<Questions, "act" | "pick">;
	readonly notices: Pick<Notices, "answer">;
	/** The login entries DevHub keeps, and the store their passwords are in. */
	readonly secrets: Pick<SecretsWiring, "credentials" | "store" | "changed">;
	/** The kept profile's cookies. */
	readonly keptCookies: BrowserHost["keptCookies"];
}

/** Another browser's cookies and saved passwords, brought in for the sites the person picks. */
export class BrowserImport {
	readonly #ports: BrowserImportPorts;

	constructor(ports: BrowserImportPorts) {
		this.#ports = ports;
	}

	/**
	 * The import's sheet while it stands: what it offered, and the answer it
	 * waits for (`answerCookieImport`).
	 */
	#cookieSheet:
		| {
				readonly sheet: string;
				readonly importId: string;
				readonly offered: ImportChoice;
				readonly settle: (choice: ImportChoice | undefined) => void;
		  }
		| undefined;

	/**
	 * `import_from_browser`: the person's Chrome or Edge cookies into the
	 * kept profile, and its saved passwords into DevHub's login entries
	 * (`devhub://web`), each for the sites they pick it for
	 * (`browser/cookieImport.ts`).
	 * Decrypted values stay in this process, from the store to the profile
	 * and to DevHub's secret store.
	 */
	async importFromBrowser(): Promise<void> {
		const act = this.#ports.questions.act();
		const platform = process.platform;
		if (!isImportPlatform(platform)) {
			this.#ports.notices.answer({
				summary:
					"Cookie とパスワードの取り込みは macOS と Linux でだけ使えます。",
			});
			return;
		}
		const cookies = this.#ports.keptCookies();
		await runBrowserImport({
			platform,
			profiles: () => chromiumProfiles(platform, homedir(), process.env),
			chooseProfile: async (profiles, keyNote) => {
				const chosen = await this.#ports.questions.pick({
					act,
					title: IMPORT_HEADING,
					question: `どのプロファイルから取り込みますか？\n${keyNote}`,
					rows: profiles.map((profile, index) => ({
						word: String(index),
						label: sourceLabel(profile),
						detail:
							profile.account === undefined
								? profile.directory
								: `${profile.account} · ${profile.directory}`,
					})),
				});
				return chosen === undefined ? undefined : profiles[Number(chosen)];
			},
			readStore: (file) => readCookieStore(file),
			readLogins: (file) => readLoginStore(file),
			planLogins: (namespace, logins, passwordOf) =>
				planLoginImport(
					this.#ports.secrets.credentials.book,
					this.#ports.secrets.store,
					namespace,
					logins,
					passwordOf,
				),
			chooseSites: ({ source, rows: sites, same, keptOut }) =>
				new Promise((resolve) => {
					const importId = randomUUID();
					const sheet = shellWindow().modals.openWatched(
						{ kind: "cookie-import", importId, source, sites, same, keptOut },
						act,
						() => {
							if (this.#cookieSheet?.importId === importId)
								this.#cookieSheet = undefined;
							resolve(undefined);
						},
					);
					this.#cookieSheet = {
						sheet,
						importId,
						offered: importOffer(sites),
						settle: resolve,
					};
				}),
			keys: (profile) => cookieKeys(profile.browser, platform),
			setCookie: (details) => cookies.set(details),
			flush: () => cookies.flushStore(),
			saveLogins: async (namespace, logins, hint) => {
				const tally = await saveImportedLogins(
					this.#ports.secrets.credentials.book,
					this.#ports.secrets.store,
					namespace,
					logins,
					hint,
				);
				// Remembered approvals and kept values are of what was.
				if (tally.added + tally.replaced.length > 0)
					this.#ports.secrets.changed();
				return tally;
			},
			credentialSources: () => this.#ports.config().credentials.sources,
			nowSeconds: () => Date.now() / 1000,
			say: (notice) => {
				this.#ports.notices.answer(notice);
			},
		});
	}

	/**
	 * The import sheet's answer: for each kind, the sites to import it of,
	 * and the entries whose password to replace, each one the sheet offered.
	 */
	answerCookieImport(importId: string, choice: ImportChoice): void {
		const open = this.#cookieSheet;
		if (open === undefined || open.importId !== importId) {
			throw new Error("there is no cookie import sheet with that id");
		}
		for (const what of ["cookies", "passwords", "replace"] as const)
			if (!choice[what].every((one) => open.offered[what].includes(one)))
				throw new Error(
					`the ${what} chosen are not all ones the import's sheet offered; nothing was imported`,
				);
		this.#cookieSheet = undefined;
		// Answered first, so the close that follows settles nothing.
		open.settle(choice);
		shellWindow().modals.closeModal(open.sheet);
	}
}
