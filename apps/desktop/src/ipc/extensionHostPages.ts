/**
 * What the pages with ends on the extension hosts' mesh ask of main about
 * the hosts (`main/extensionHosts/`), and what main says of them: an Editor,
 * and a page host for its extensions' pages.
 *
 * An end itself is a port, which is no message's to carry: main posts it to
 * the document (`EXTENSION_HOST_PORT_CHANNEL`), and the preload posts it on
 * into the page's own world (`EXTENSION_HOST_PORT_MESSAGE`,
 * `ExtensionHostEndWire`).
 */

import { family, nothing, push, send } from "./calls.js";
import type { ExtensionHostStateWire } from "./extensionHost.js";

/** The channel main posts an instance's end on: `[instance, ExtensionHostEndWire]`, and the port. */
export const EXTENSION_HOST_PORT_CHANNEL = "devhub:extensionHosts:port";

export const EDITOR_HOST_CALLS = family(
	"editorHosts",
	{
		/**
		 * The page (re)started and wants its Workspace's extension hosts: any
		 * it had end, new ones start. Each of the page's ends of the mesh then
		 * arrives as a window message.
		 */
		startExtensionHosts: send<() => void>({ heard: nothing }),
		/** The page's next request after a drop: a `disconnected` host starts again. */
		reconnectExtensionHosts: send<() => void>({ heard: nothing }),
		/** Each of the Workspace's hosts' state, and the UI host's, as it changes. */
		onExtensionHostState: push<ExtensionHostStateWire>(),
	},
	"editor",
);

export const PAGE_HOST_HOST_CALLS = family(
	"pageHostHosts",
	{
		/**
		 * The page host (re)started, or its page that could not be opened is tried
		 * again, and wants its port to the UI host, for its extensions' pages; a UI
		 * host that is down is started for it. The port arrives as an Editor's do.
		 */
		startPageHostPages: send<() => void>({ heard: nothing }),
		/** The UI host's state, as it changes: while it is `down` no port comes. */
		onExtensionHostState: push<ExtensionHostStateWire>(),
	},
	"pageHost",
);
