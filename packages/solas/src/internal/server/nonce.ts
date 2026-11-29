import { RequestContext } from '../env/request-context.js'

/**
 * Get the CSP nonce for the current request, if the render is request-time.
 * @returns The request nonce, or undefined during build/prerender.
 */
export function nonce() {
	return RequestContext.get()?.nonce
}
