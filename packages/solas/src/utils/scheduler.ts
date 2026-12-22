export type SchedulerOptions = {
	/**
	 * How often the shared tick checks pending long delays. Defaults to 500ms.
	 */
	tickMs?: number
	/**
	 * Delays below this value use their own exact timer. Defaults to 1000ms.
	 */
	exactBelowMs?: number
}

type ScheduledTask = {
	at: number
	run: () => void
	index: number
}

type Timer = ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>

/**
 * Lets Node exit while a timer is still pending. Other runtimes return numeric
 * timer handles that do not have an `unref` method.
 */
function unrefTimer(timer: Timer) {
	if (
		typeof timer === 'object' &&
		timer !== null &&
		'unref' in timer &&
		typeof timer.unref === 'function'
	) {
		timer.unref()
	}
}

/**
 * Runs callbacks after a delay.
 *
 * Delays shorter than `exactBelowMs` use one native timeout per callback, so
 * they fire close to the requested time instead of waiting for a tick. Longer
 * delays are kept in a min-heap and drained by one interval that ticks every
 * `tickMs`. A long delay therefore fires between its deadline and one tick
 * after it, while all long callbacks share a single timer.
 *
 * Each scheduler owns its heap, timers, and interval. Clearing one scheduler
 * does not affect another.
 */
export class Scheduler {
	/**
	 * Min-heap ordered by `at`: the earliest task is always at index 0.
	 */
	#tasks: ScheduledTask[] = []
	/**
	 * Short timers are tracked so they can be cleared with the rest.
	 */
	#exactTimers = new Set<ReturnType<typeof setTimeout>>()
	/**
	 * Created when the first long task arrives and stopped when the heap empties.
	 */
	#interval: ReturnType<typeof setInterval> | undefined
	#tickMs: number
	#exactBelowMs: number

	/**
	 * Creates a scheduler with optional shared tick and exact timer thresholds.
	 */
	constructor(options: SchedulerOptions = {}) {
		this.#tickMs = options.tickMs ?? 500
		this.#exactBelowMs = options.exactBelowMs ?? 1000

		if (!Number.isFinite(this.#tickMs) || this.#tickMs <= 0) {
			throw new RangeError('tickMs must be a positive finite number')
		}

		if (!Number.isFinite(this.#exactBelowMs) || this.#exactBelowMs < 0) {
			throw new RangeError('exactBelowMs must be a non-negative finite number')
		}
	}

	/**
	 * Number of callbacks waiting to run, including exact timers and shared-tick
	 * tasks.
	 */
	get size() {
		return this.#tasks.length + this.#exactTimers.size
	}

	/**
	 * Schedules `run` to run after `delayMs` milliseconds. Returns a function
	 * that cancels the callback if it has not run yet.
	 */
	schedule(delayMs: number, run: () => void) {
		return this.scheduleAt(Date.now() + delayMs, run)
	}

	/**
	 * Schedules `run` to run at an absolute `Date.now()` timestamp. Returns a
	 * function that cancels the callback if it has not run yet.
	 */
	scheduleAt(at: number, run: () => void) {
		const delayMs = at - Date.now()

		// a coarse tick can be too late for a short delay, so those use one
		// native timeout per callback to keep their fire time close to the
		// requested deadline
		if (delayMs < this.#exactBelowMs) {
			return this.#scheduleExact(delayMs, run)
		}

		return this.#scheduleShared(at, run)
	}

	/**
	 * Cancels every pending callback and stops the shared tick. The scheduler
	 * can be reused afterwards.
	 */
	clear() {
		// short timers are independent native handles, so cancel each one directly
		for (const timer of this.#exactTimers) {
			clearTimeout(timer)
		}

		// drop the handles so `size` reports no pending work straight away
		this.#exactTimers.clear()

		// detach every heap task before emptying the array; a cancel function
		// held by a caller then sees index -1 and cannot remove a new task that
		// later occupies the same slot after the scheduler is reused
		for (const task of this.#tasks) {
			task.index = -1
		}

		this.#tasks.length = 0

		// there is nothing left for the shared tick to drain
		if (this.#interval !== undefined) {
			clearInterval(this.#interval)
			this.#interval = undefined
		}
	}

	/**
	 * Schedules one callback on its own native timeout for a short delay.
	 */
	#scheduleExact(delayMs: number, run: () => void) {
		let timer: ReturnType<typeof setTimeout>

		timer = setTimeout(
			() => {
				// remove the handle before running so `size` is accurate while the
				// callback executes and a later cancel call is a no-op
				this.#exactTimers.delete(timer)
				run()
			},
			Math.max(0, delayMs),
		)

		this.#exactTimers.add(timer)
		unrefTimer(timer)

		return () => {
			// only clear a timer that is still pending, so cancelling twice or
			// cancelling after the callback ran does nothing
			if (!this.#exactTimers.delete(timer)) return
			clearTimeout(timer)
		}
	}

	/**
	 * Adds one callback to the shared min-heap and starts the tick when needed.
	 */
	#scheduleShared(at: number, run: () => void) {
		const task: ScheduledTask = {
			at,
			run,
			// store the task's position so it can be removed later without
			// searching the heap
			index: this.#tasks.length,
		}

		this.#tasks.push(task)
		// restore heap order after appending at the end of the array
		this.#siftUp(task.index)

		// one interval serves every long task on this scheduler; it starts only
		// when a task arrives and is stopped by #stopIntervalIfIdle below
		if (this.#interval === undefined) {
			this.#interval = setInterval(() => this.#runDue(), this.#tickMs)
			unrefTimer(this.#interval)
		}

		return () => {
			// remove just this task and stop the tick if it was the last one
			this.#remove(task)
			this.#stopIntervalIfIdle()
		}
	}

	/**
	 * Runs every shared-heap callback whose timestamp has passed.
	 */
	#runDue() {
		const now = Date.now()

		// the heap root is the earliest task; if it is still in the future,
		// every other task is too, so no scan is needed
		while (this.#tasks.length > 0 && this.#tasks[0].at <= now) {
			const task = this.#tasks[0]

			// remove the task before running it so its callback can schedule
			// more work or clear the scheduler without this task still looking
			// pending
			this.#remove(task)
			task.run()
		}

		this.#stopIntervalIfIdle()
	}

	/**
	 * Stops the shared tick once no long tasks remain. Exact timers do not need
	 * the shared tick, so an idle scheduler keeps no interval running.
	 */
	#stopIntervalIfIdle() {
		if (this.#tasks.length > 0 || this.#interval === undefined) return

		clearInterval(this.#interval)
		this.#interval = undefined
	}

	/**
	 * Swaps two heap entries and keeps their stored indices in sync.
	 */
	#swap(first: ScheduledTask, second: ScheduledTask) {
		const firstIndex = first.index
		const secondIndex = second.index

		this.#tasks[firstIndex] = second
		this.#tasks[secondIndex] = first
		first.index = secondIndex
		second.index = firstIndex
	}

	/**
	 * Moves a task up toward the root until its parent is due no later than it.
	 */
	#siftUp(index: number) {
		let current = index

		// this is an array-backed binary heap: each level is stored left to
		// right, so the parent of an index is at (index - 1) >> 1
		while (current > 0) {
			const parent = (current - 1) >> 1

			// heap order is restored when the parent is due at or before this
			// task, because every ancestor is then due no later than the parent
			if (this.#tasks[parent].at <= this.#tasks[current].at) break

			// the task is earlier than its parent, so swap them and keep moving up
			this.#swap(this.#tasks[parent], this.#tasks[current])
			current = parent
		}
	}

	/**
	 * Moves a task down toward the leaves until both children are due no earlier
	 * than it.
	 */
	#siftDown(index: number) {
		let current = index

		while (true) {
			// the two children of `current` are twice its index plus one and two
			const left = current * 2 + 1
			if (left >= this.#tasks.length) break

			const right = left + 1
			let smallest = left

			// pick the earlier child so it can be compared with the current task
			if (right < this.#tasks.length && this.#tasks[right].at < this.#tasks[left].at) {
				smallest = right
			}

			// if the current task is due no later than its earlier child, both
			// children are due at or after it and heap order is restored
			if (this.#tasks[current].at <= this.#tasks[smallest].at) break

			// the earlier child belongs above the current task, so swap them and
			// continue down from the child's old position
			this.#swap(this.#tasks[current], this.#tasks[smallest])
			current = smallest
		}
	}

	/**
	 * Removes one task from the heap using its stored index and repairs the order.
	 */
	#remove(task: ScheduledTask) {
		// a task marked as detached is already gone; cancelling it again is a no-op
		const index = task.index
		if (index < 0) return

		// shrink the heap by taking its last entry, which fills the freed slot
		const last = this.#tasks.pop()
		if (!last || index === this.#tasks.length) {
			// the removed task was already the last entry, so nothing moves
			task.index = -1
			return
		}

		this.#tasks[index] = last
		last.index = index

		// the last task may be earlier than its new parent, or later than one of
		// its children; sift in the direction that restores the heap
		if (index > 0 && last.at < this.#tasks[(index - 1) >> 1].at) {
			this.#siftUp(index)
		} else {
			this.#siftDown(index)
		}

		// mark the removed task as detached so its cancel function cannot remove
		// whatever task later occupies the same slot
		task.index = -1
	}
}
