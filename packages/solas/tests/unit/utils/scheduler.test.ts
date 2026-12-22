import { afterEach, describe, expect, it, vi } from 'vitest'

import { Scheduler } from '../../../src/utils/scheduler.js'

describe('Scheduler', () => {
	afterEach(() => {
		vi.useRealTimers()
	})

	it('runs short tasks on exact timers', () => {
		vi.useFakeTimers()
		const scheduler = new Scheduler()
		const run = vi.fn()

		scheduler.schedule(10, run)
		vi.advanceTimersByTime(9)
		expect(run).not.toHaveBeenCalled()

		vi.advanceTimersByTime(1)
		expect(run).toHaveBeenCalledOnce()
		expect(scheduler.size).toBe(0)
	})

	it('runs long tasks from the shared tick in order', () => {
		vi.useFakeTimers()
		const scheduler = new Scheduler()
		const first = vi.fn()
		const second = vi.fn()

		scheduler.schedule(1200, first)
		scheduler.scheduleAt(Date.now() + 1600, second)

		vi.advanceTimersByTime(1000)
		expect(first).not.toHaveBeenCalled()

		vi.advanceTimersByTime(500)
		expect(first).toHaveBeenCalledOnce()
		expect(second).not.toHaveBeenCalled()

		vi.advanceTimersByTime(500)
		expect(second).toHaveBeenCalledOnce()
		expect(scheduler.size).toBe(0)
	})

	it('cancels scheduled work', () => {
		vi.useFakeTimers()
		const scheduler = new Scheduler()
		const short = vi.fn()
		const long = vi.fn()

		const cancelShort = scheduler.schedule(10, short)
		const cancelLong = scheduler.schedule(1200, long)
		expect(scheduler.size).toBe(2)

		cancelShort()
		cancelLong()
		expect(scheduler.size).toBe(0)

		vi.advanceTimersByTime(2000)
		expect(short).not.toHaveBeenCalled()
		expect(long).not.toHaveBeenCalled()
	})

	it('clears all pending work', () => {
		vi.useFakeTimers()
		const scheduler = new Scheduler()
		const short = vi.fn()
		const long = vi.fn()

		scheduler.schedule(10, short)
		scheduler.schedule(1200, long)
		scheduler.clear()
		expect(scheduler.size).toBe(0)

		vi.advanceTimersByTime(2000)
		expect(short).not.toHaveBeenCalled()
		expect(long).not.toHaveBeenCalled()
	})

	it('ignores stale cancellations after clear', () => {
		vi.useFakeTimers()
		const scheduler = new Scheduler()
		const cancelOld = scheduler.schedule(1200, vi.fn())
		const next = vi.fn()

		scheduler.clear()
		scheduler.schedule(1200, next)
		cancelOld()

		vi.advanceTimersByTime(1500)
		expect(next).toHaveBeenCalledOnce()
	})
})
