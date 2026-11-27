export type RedirectStatusCode = 301 | 302 | 307 | 308
export type RedirectType = 'replace' | 'push'

export type RedirectOptions = {
	status?: RedirectStatusCode
	type?: RedirectType
}

export type RedirectLike = Pick<Error, 'name' | 'message' | 'stack'> &
	Partial<Pick<Redirect, 'digest' | 'status' | 'type' | 'url'>>

function isRedirectStatusCode(value: unknown): value is RedirectStatusCode {
	return value === 301 || value === 302 || value === 307 || value === 308
}

function isRedirectType(value: unknown): value is RedirectType {
	return value === 'replace' || value === 'push'
}

/**
 * Validate the options for redirect().
 */
function validateOptions(options: RedirectOptions) {
	if (options.status !== undefined && !isRedirectStatusCode(options.status)) {
		throw new TypeError('redirect() status must be 301, 302, 307, or 308')
	}

	if (options.type !== undefined && !isRedirectType(options.type)) {
		throw new TypeError('redirect() type must be "replace" or "push"')
	}
}

/**
 * Redirect exception class to signal a redirect.
 */
export class Redirect extends Error {
	readonly status: RedirectStatusCode
	readonly type: RedirectType
	readonly typeExplicit: boolean
	digest?: string

	constructor(
		public readonly url: string,
		options: RedirectOptions = {},
	) {
		validate(url)
		validateOptions(options)

		const status = options.status ?? 307
		const type = options.type ?? 'replace'

		super(`Redirecting to ${url} with status ${status}`)

		this.name = 'Redirect'
		this.status = status
		this.type = type
		this.typeExplicit = options.type !== undefined
		this.digest = `${REDIRECT_DIGEST_PREFIX}:${status}:${type}:${url}`
	}
}

export const REDIRECT_DIGEST_PREFIX = 'REDIRECT'

type RedirectHandler = (redirect: Redirect) => void
let redirectHandler: RedirectHandler | undefined

/**
 * Register a server-side observer for redirects. Client bundles do not set one.
 */
export function setRedirectHandler(handler: RedirectHandler | undefined) {
	redirectHandler = handler
}

/**
 * Validate a url for use in the redirect() function.
 */
function validate(url: string) {
	if (url.startsWith('//')) {
		throw new TypeError('redirect() does not allow protocol-relative URLs')
	}

	// reject urls with control characters to prevent header injection
	for (const char of url) {
		if (char === '\r' || char === '\n') {
			throw new TypeError('redirect() does not allow control characters')
		}
	}

	// good
	if (url.startsWith('/')) return

	let parsed: URL

	try {
		parsed = new URL(url)
	} catch {
		throw new TypeError('redirect() expects a relative path or an absolute http(s) URL')
	}

	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new TypeError('redirect() only supports http:// and https:// URLs')
	}
}

/**
 * Check if an error is a Redirect error.
 */
export function isRedirect(err: unknown): err is Redirect {
	return (
		typeof err === 'object' &&
		err !== null &&
		'digest' in err &&
		typeof err.digest === 'string' &&
		err.digest.startsWith(REDIRECT_DIGEST_PREFIX)
	)
}

export function toRedirect(err: unknown): Redirect {
	if (err instanceof Redirect) return err

	let digestStatus: RedirectStatusCode | undefined
	let digestType: RedirectType | undefined
	let digestUrl: string | undefined

	if (
		typeof err === 'object' &&
		err !== null &&
		'digest' in err &&
		typeof err.digest === 'string'
	) {
		const [prefix, rawStatus, rawType, ...rawUrlParts] = err.digest.split(':')
		const status = Number(rawStatus)

		if (prefix === REDIRECT_DIGEST_PREFIX && isRedirectStatusCode(status)) {
			digestStatus = status

			if (isRedirectType(rawType)) {
				digestType = rawType
				digestUrl = rawUrlParts.join(':')
			} else {
				digestUrl = [rawType, ...rawUrlParts].join(':')
			}
		}
	}

	const status =
		digestStatus ??
		(typeof err === 'object' &&
		err !== null &&
		'status' in err &&
		isRedirectStatusCode(err.status)
			? err.status
			: 307)
	const type =
		digestType ??
		(typeof err === 'object' && err !== null && 'type' in err && isRedirectType(err.type)
			? err.type
			: 'replace')

	const url =
		digestUrl ||
		(typeof err === 'object' &&
		err !== null &&
		'url' in err &&
		typeof err.url === 'string'
			? err.url
			: undefined)

	if (!url) {
		throw new TypeError('could not reconstruct the redirect target')
	}

	return new Redirect(url, { status, type })
}

export function toRedirectLike(error: Redirect | Error): RedirectLike {
	return {
		name: error.name,
		message: error.message,
		...('digest' in error && typeof error.digest === 'string'
			? { digest: error.digest }
			: {}),
		...('url' in error && typeof error.url === 'string' ? { url: error.url } : {}),
		...('status' in error && isRedirectStatusCode(error.status)
			? { status: error.status }
			: {}),
		...('type' in error && isRedirectType(error.type) ? { type: error.type } : {}),
	}
}

/**
 * Throws a Redirect exception to signal a redirect.
 * @param url - The application-relative URL or absolute http/https URL to redirect to.
 * @param options - The HTTP status and browser-history type for the redirect.
 */
export function redirect(url: string, options: RedirectOptions = {}): never {
	const redirect = new Redirect(url, options)

	redirectHandler?.(redirect)

	throw redirect
}
