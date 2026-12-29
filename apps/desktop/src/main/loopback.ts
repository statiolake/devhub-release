/**
 * Servers on this machine alone. Node loads this file as it is, for the
 * runs of the app (`test/harness/`).
 */
import { createServer, type AddressInfo, type Server } from "node:net";

/** `server`, listening on 127.0.0.1 at a port the system picks: the port. */
export async function listenOnLoopback(server: Server): Promise<number> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
	return (server.address() as AddressInfo).port;
}

/** A port nothing on this machine listens on now. */
export async function freePort(): Promise<number> {
	const server = createServer();
	const port = await listenOnLoopback(server);
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}
