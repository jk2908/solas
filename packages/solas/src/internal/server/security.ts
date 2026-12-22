import type { SecurityConfig } from '../../types.js'

const DEFAULT_SECURITY = {
	headers: true,
	bodyLimitBytes: 1_048_576,
	requestTimeoutMs: 30_000,
} as const

/**
 * Security configuration that disables all framework defaults.
 */
export const UNSAFE_DEFAULTS = {
	headers: false,
	bodyLimitBytes: Number.POSITIVE_INFINITY,
	requestTimeoutMs: Number.POSITIVE_INFINITY,
} as const satisfies SecurityConfig

const SECURITY_HEADERS = {
	'x-content-type-options': 'nosniff',
	'x-frame-options': 'DENY',
	'referrer-policy': 'strict-origin-when-cross-origin',
	'cross-origin-opener-policy': 'same-origin',
	'cross-origin-resource-policy': 'same-origin',
	'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
} as const

const HSTS = 'max-age=15552000; includeSubDomains'

/**
 * Error raised when a request body exceeds the configured limit.
 */
export class PayloadTooLargeError extends Error {
	constructor(readonly limit: number) {
		super(`request body exceeds ${limit} bytes`)
		this.name = 'PayloadTooLargeError'
	}
}

/**
 * Fill in the security settings that were not configured.
 */
export function withSecurityDefaults(config: SecurityConfig = {}) {
	return {
		headers: config.headers ?? DEFAULT_SECURITY.headers,
		bodyLimitBytes: config.bodyLimitBytes ?? DEFAULT_SECURITY.bodyLimitBytes,
		requestTimeoutMs: config.requestTimeoutMs ?? DEFAULT_SECURITY.requestTimeoutMs,
	}
}

/**
 * Check whether an error represents an oversized request body.
 */
export function isPayloadTooLarge(error: unknown): error is PayloadTooLargeError {
	return error instanceof PayloadTooLargeError
}

function isHttpsRequest(req: Request) {
	const forwarded = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
	if (forwarded) return forwarded === 'https'

	try {
		return new URL(req.url).protocol === 'https:'
	} catch {
		return false
	}
}

/**
 * Apply the default response headers to a response.
 */
export function applySecurityHeaders(headers: Headers, req: Request) {
	let changed = false

	for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
		if (headers.has(name)) continue
		headers.set(name, value)
		changed = true
	}

	if (
		!import.meta.env.DEV &&
		isHttpsRequest(req) &&
		!headers.has('strict-transport-security')
	) {
		headers.set('strict-transport-security', HSTS)
		changed = true
	}

	if (headers.has('server')) {
		headers.delete('server')
		changed = true
	}

	return changed
}

function createLimitedBody(source: ReadableStream<Uint8Array>, limit: number) {
	const reader = source.getReader()
	let received = 0

	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const { done, value } = await reader.read()

			if (done) {
				controller.close()
				return
			}

			received += value.byteLength

			if (received > limit) {
				void reader.cancel().catch(() => {})
				controller.error(new PayloadTooLargeError(limit))
				return
			}

			controller.enqueue(value)
		},
		cancel(reason) {
			return reader.cancel(reason)
		},
	})
}

/**
 * Apply the configured body limit and request signal without rebuilding
 * requests that are already known to be safe.
 */
export function applyRequestGuards(
	req: Request,
	{ bodyLimitBytes, signal }: { bodyLimitBytes: number; signal?: AbortSignal },
) {
	let body: ReadableStream<Uint8Array> | undefined
	let wrappedBody = false

	// known-length bodies can be rejected without wrapping the stream
	if (Number.isFinite(bodyLimitBytes) && bodyLimitBytes > 0 && req.body) {
		const contentLength = req.headers.get('content-length')
		const declared = contentLength === null ? undefined : Number(contentLength)

		if (declared !== undefined && Number.isFinite(declared)) {
			if (declared > bodyLimitBytes) throw new PayloadTooLargeError(bodyLimitBytes)
		} else {
			// count unknown-length bodies as they stream
			body = createLimitedBody(req.body, bodyLimitBytes)
			wrappedBody = true
		}
	}

	if (!wrappedBody && !signal) return req

	// only rebuild the request when a body wrapper or signal is needed
	const init: RequestInit & { duplex?: 'half' } = {}

	if (signal) init.signal = signal

	if (wrappedBody) {
		init.body = body
		init.duplex = 'half'
	}

	return new Request(req, init)
}
