/** Node loads this file as it is, for the runs of the app (`test/harness/`). */
import { createServer, type AddressInfo, type Server } from "node:net";

export const LOOPBACK = "127.0.0.1";

/** At a port the system picks, which is the answer. */
export async function listenOnLoopback(server: Server): Promise<number> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, LOOPBACK, () => {
			server.off("error", reject);
			resolve();
		});
	});
	return (server.address() as AddressInfo).port;
}

export async function freePort(): Promise<number> {
	const server = createServer();
	const port = await listenOnLoopback(server);
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}
