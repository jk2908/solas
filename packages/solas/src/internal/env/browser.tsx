import {
	StrictMode,
	Suspense,
	startTransition,
	useCallback,
	useState,
	useTransition,
} from 'react'
import { hydrateRoot } from 'react-dom/client'

import {
	createFromFetch,
	createFromReadableStream,
	createTemporaryReferenceSet,
	encodeReply,
	setServerCallback,
} from '@vitejs/plugin-rsc/browser'

import { getDocumentNonce } from '../../utils/get-document-nonce.js'
import { createLogger } from '../../utils/logger.js'

import type { BrowserConfig } from '../../types.js'
import type { RscPayload } from './rsc.js'
import * as Events from '../../events.js'
import { BrowserRouterProvider } from '../browser-router/router.js'
import { RedirectBoundary } from '../navigation/redirect-boundary.js'
import { isRedirect, toRedirect } from '../navigation/redirect.js'

const logger = createLogger('hmr')
import { ErrorBoundary } from '../ui/error-boundary.js'
import { rscStream } from './flight.js'
import { isKnownError } from './utils.js'

/**
 * Browser RSC hydration entry point.
 */
export async function browser(config: BrowserConfig = {}) {
	// read the initial payload from the inline __FLIGHT_DATA pushes that were
	// injected into the html document during ssr/prerender
	const payload = await createFromReadableStream<RscPayload>(rscStream)

	const payloadSetter: { current: (payload: RscPayload) => void } = {
		current: () => {},
	}

	function A() {
		const [p, setP] = useState<RscPayload>(payload)
		const [isPending, startTransition] = useTransition()

		const setPayloadInTransition = useCallback((payload: RscPayload) => {
			startTransition(() => {
				setP(payload)
			})
		}, [])

		// make the latest payload updater available to action/hmr callbacks
		// immediately during render, without waiting for an effect to run
		payloadSetter.current = setPayloadInTransition

		return (
			<BrowserRouterProvider
				setPayload={setPayloadInTransition}
				isNavigating={isPending}
				url={p.url}
				metadata={p.metadata}
				clientCss={p.clientCss}
				clientJs={p.clientJs}
				segments={p.segments}
				params={p.params}
				config={config}>
				<RedirectBoundary resetKey={`${p.url.pathname}${p.url.search ?? ''}`}>
					<ErrorBoundary fallback={null}>
						<Suspense fallback={null}>{p.root}</Suspense>
					</ErrorBoundary>
				</RedirectBoundary>
			</BrowserRouterProvider>
		)
	}

	setServerCallback(async (id, args) => {
		const url = new URL(window.location.href)
		const temporaryReferences = createTemporaryReferenceSet()
		const headers = new Headers({
			accept: 'text/x-component',
			'x-rsc-action-id': id,
		})
		const nonce = getDocumentNonce()

		if (nonce) headers.set('x-solas-nonce', nonce)

		const payload = await createFromFetch<RscPayload>(
			fetch(url, {
				method: 'POST',
				body: await encodeReply(args, { temporaryReferences }),
				headers,
			}),
			{ temporaryReferences },
		)

		window.dispatchEvent(
			new CustomEvent(Events.REVALIDATE, {
				detail: { paths: payload.cache?.invalidatedPaths },
			}),
		)

		const { ok, data } = payload.returnValue ?? {}

		// a redirect from a Server Action is a client-side navigation; do not
		// replace the current payload with the redirect error first
		if (!ok && isRedirect(data)) {
			const redirect = toRedirect(data)

			window.dispatchEvent(
				new CustomEvent(Events.REDIRECT, {
					detail: { url: redirect.url, type: redirect.type },
				}),
			)

			return undefined
		}

		payloadSetter.current(payload)

		if (!ok) throw data

		return data
	})

	// hydrate as a transition so the browser can paint the server markup
	// before React starts walking the tree
	startTransition(() => {
		hydrateRoot(
			document,
			<StrictMode>
				<A />
			</StrictMode>,
			{
				formState: payload.formState,
				onCaughtError(error) {
					if (isKnownError(error)) return
					logger.error('Error caught by a boundary', error)
				},
			},
		)
	})

	if (import.meta.hot) {
		import.meta.hot.on?.('rsc:update', async () => {
			try {
				const headers = new Headers({ Accept: 'text/x-component' })
				const nonce = getDocumentNonce()

				if (nonce) headers.set('x-solas-nonce', nonce)

				const p = await createFromFetch<RscPayload>(
					fetch(window.location.href, { headers }),
				)
				payloadSetter.current(p)
			} catch (err) {
				logger.error('Failed to refresh the RSC payload after an HMR update', err)
			}
		})
	}
}
