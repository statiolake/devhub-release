import { homedir } from "node:os";
import { join } from "node:path";

/** What DevHub's builds keep of `name` on this machine: `devhub_cache` of `scripts/product_metadata.py`, which `product_metadata_test.py` holds this to. */
export const devhubCache = (name) =>
  join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "devhub", name);
