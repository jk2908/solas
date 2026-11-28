'use client'

import { Component, useEffect } from 'react'

import type { BoundaryError } from '../boundary-error.js'
import { useRouter } from '../browser-router/use-router.js'
import { isRedirect, toRedirect, type Redirect } from './redirect.js'

export type Props = {
	fallback: ((error: BoundaryError) => React.ReactNode) | React.ReactNode
	children: React.ReactNode
	resetKey?: string
}

class Boundary extends Component<
	Props,
	{
		error: BoundaryError | null
		resetKey?: string
	}
> {
	constructor(props: Props) {
		super(props)

		this.state = { error: null, resetKey: props.resetKey }
	}

	static getDerivedStateFromError(error: Error) {
		return { error }
	}

	static getDerivedStateFromProps(props: Props, state: { resetKey?: string }) {
		if (props.resetKey !== state.resetKey) {
			return { error: null, resetKey: props.resetKey }
		}

		return null
	}

	render() {
		const { error } = this.state

		if (!error) return this.props.children

		return typeof this.props.fallback === 'function'
			? this.props.fallback(error)
			: this.props.fallback
	}
}

function BrowserRedirect({ redirect }: { redirect: Redirect }) {
	const router = useRouter()

	useEffect(() => {
		void router.go(redirect.url, { replace: redirect.type !== 'push' })
	}, [redirect, router])

	return null
}

/**
 * A component that catches redirect errors in its child component tree. On the
 * server it leaves a meta refresh for streaming responses; in the browser it
 * hands the redirect to the router.
 */
export function RedirectBoundary({
	children,
	resetKey,
}: {
	children: React.ReactNode
	resetKey?: string
}) {
	return (
		<Boundary
			resetKey={resetKey}
			fallback={err => {
				if (!isRedirect(err)) throw err

				const redirect = toRedirect(err)

				if (typeof window !== 'undefined') {
					return <BrowserRedirect redirect={redirect} />
				}

				return <meta httpEquiv="refresh" content={`0;url=${redirect.url}`} />
			}}>
			{children}
		</Boundary>
	)
}
