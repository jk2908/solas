/**
 * Small bounded map with least-recently-used eviction.
 */
export class LruCache<K, V> {
	#entries = new Map<K, V>()
	maxEntries: number

	constructor(maxEntries = 100) {
		this.maxEntries = maxEntries
	}

	get(key: K) {
		const value = this.#entries.get(key)
		if (value === undefined) return

		this.#entries.delete(key)
		this.#entries.set(key, value)
		return value
	}

	has(key: K) {
		return this.#entries.has(key)
	}

	set(key: K, value: V) {
		this.#entries.delete(key)
		this.#entries.set(key, value)
		this.#trim()
	}

	delete(key: K) {
		this.#entries.delete(key)
	}

	clear() {
		this.#entries.clear()
	}

	get size() {
		return this.#entries.size
	}

	entries() {
		return this.#entries.entries()
	}

	keys() {
		return this.#entries.keys()
	}

	values() {
		return this.#entries.values()
	}

	#trim() {
		while (this.#entries.size > this.maxEntries) {
			const oldest = this.#entries.keys().next().value
			if (oldest === undefined) return
			this.#entries.delete(oldest)
		}
	}
}
