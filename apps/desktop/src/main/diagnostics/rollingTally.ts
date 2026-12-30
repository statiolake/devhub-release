/**
 * How often something happened lately, in memory that does not grow.
 * `devhub --metrics` is the only reader and most sessions never ask, so nothing
 * may wait for a reading to be pruned: a list of timestamps kept that way was
 * found holding twenty-seven million entries, and the first reading, a filter
 * over all of them, froze DevHub.
 *
 * So events are counted in a fixed ring of buckets over the window. The oldest
 * bucket is included whole: a minute in sixty buckets is a minute give or take
 * a second, which nobody told a rate can tell.
 *
 * Keys are what an event was about: a machine, a notice code, an identity.
 */
import { ringPlace } from "../../model/ringPlace.js";
import { isWhole } from "../../model/wholeNumber.js";

const DEFAULT_BUCKETS = 60;

/** The key of a tally that counts one kind of event. */
const UNKEYED = "";

export class RollingTally {
	readonly #bucketMs: number;
	readonly #epochs: number[];
	readonly #counts: Map<string, number>[];
	readonly #clock: () => number;

	/**
	 * @param buckets How finely the window is divided: the resolution of its
	 * edge, and the memory this costs.
	 */
	constructor(
		windowMs: number,
		buckets: number = DEFAULT_BUCKETS,
		clock: () => number = Date.now,
	) {
		if (!isWhole(buckets, 1)) {
			throw new Error("a rolling tally needs at least one bucket");
		}
		if (!(windowMs > 0)) {
			throw new Error("a rolling tally needs a window");
		}
		this.#bucketMs = Math.ceil(windowMs / buckets);
		this.#epochs = Array.from({ length: buckets }, () => -1);
		this.#counts = Array.from({ length: buckets }, () => new Map());
		this.#clock = clock;
	}

	record(key: string = UNKEYED): void {
		const bucket = this.#bucket(this.#epoch());
		bucket.set(key, (bucket.get(key) ?? 0) + 1);
	}

	count(key: string = UNKEYED): number {
		let total = 0;
		for (const bucket of this.#live()) {
			total += bucket.get(key) ?? 0;
		}
		return total;
	}

	/** Every key with something in the window. */
	totals(): Map<string, number> {
		const totals = new Map<string, number>();
		for (const bucket of this.#live()) {
			for (const [key, count] of bucket) {
				totals.set(key, (totals.get(key) ?? 0) + count);
			}
		}
		return totals;
	}

	/**
	 * How many counters it holds now, at most one per key per bucket: for the
	 * test of the bound.
	 */
	retained(): number {
		let held = 0;
		for (const bucket of this.#counts) held += bucket.size;
		return held;
	}

	get buckets(): number {
		return this.#epochs.length;
	}

	#epoch(): number {
		return Math.floor(this.#clock() / this.#bucketMs);
	}

	/**
	 * The bucket this epoch belongs in, emptied first if the ring has come all
	 * the way round to it: the only place anything is forgotten.
	 */
	#bucket(epoch: number): Map<string, number> {
		const index = ringPlace(epoch, this.#epochs.length);
		const counts = this.#counts[index];
		if (counts === undefined) throw new Error("a tally lost a bucket");
		if (this.#epochs[index] !== epoch) {
			this.#epochs[index] = epoch;
			counts.clear();
		}
		return counts;
	}

	*#live(): Generator<Map<string, number>> {
		const oldest = this.#epoch() - this.#epochs.length + 1;
		for (const [index, epoch] of this.#epochs.entries()) {
			if (epoch < oldest) continue;
			const counts = this.#counts[index];
			if (counts !== undefined) yield counts;
		}
	}
}
