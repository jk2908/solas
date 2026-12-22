import { isPromiseLike } from '../../utils/async.js'
import { createLogger } from '../../utils/logger.js'

import type { EndpointErrorHandler } from '../../types.js'
import { isHttpException, toHttpException } from '../navigation/http-exception.js'
import { isRedirect, toRedirect } from '../navigation/redirect.js'
import { fail } from './response.js'
import { isPayloadTooLarge } from './security.js'

const logger = createLogger('endpoint')

/**
 * Handle an endpoint failure with an optional user hook.
 */
export function handleEndpointError(
	error: unknown,
	request: Request,
	onError?: EndpointErrorHandler,
) {
	if (!isHttpException(error) && !isRedirect(error) && !isPayloadTooLarge(error)) {
		logger.error('Endpoint failed', error)
	}

	function fallback() {
		if (isRedirect(error)) {
			const redirect = toRedirect(error)

			return new Response(null, {
				status: redirect.status,
				headers: { location: redirect.url },
			})
		}

		if (isHttpException(error)) {
			const exception = toHttpException(error)
			return fail(exception.status, exception.message)
		}

		if (isPayloadTooLarge(error)) return fail(413, 'Payload too large')

		return fail(500, 'Internal Server Error')
	}

	if (!onError) return fallback()

	let custom: Response | void | Promise<Response | void>

	try {
		custom = onError(error, request)
	} catch (hookError) {
		logger.error('Endpoint error hook failed', hookError)
		return fallback()
	}

	if (custom instanceof Response) return custom

	if (isPromiseLike(custom)) {
		return Promise.resolve(custom).then(
			result => (result instanceof Response ? result : fallback()),
			hookError => {
				logger.error('Endpoint error hook failed', hookError)
				return fallback()
			},
		)
	}

	return fallback()
}
