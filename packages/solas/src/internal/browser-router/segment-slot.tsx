'use client'

import {
	cloneElement,
	createContext,
	isValidElement,
	Suspense,
	use,
	useContext,
	type ReactElement,
	type ReactNode,
} from 'react'

import type { RscPayload } from '../env/rsc.js'
import type { Metadata } from '../metadata.js'
import { HttpExceptionBoundary } from '../navigation/http-exception-boundary.js'

export type SegmentMeta = {
	loading?: ReactNode
	errors?: Partial<Record<401 | 403 | 404 | 500, ReactElement | null>>
	head?: Metadata.Item | Promise<Metadata.Item>
}

export type SegmentReference = {
	id: string
	meta?: SegmentMeta
}

export type SegmentState = {
	page: RscPayload | null
	layouts: Map<string, ReactNode>
	meta: Map<string, SegmentMeta>
}

export const SegmentContext = createContext<SegmentState | null>(null)

/**
 * Supplies the target subtree for an independently cached layout node.
 */
const ChildContext = createContext<ReactNode>(null)

export function ChildSlot() {
	return useContext(ChildContext)
}

/**
 * Marks the page root inside a combined page/layout segment patch.
 */
export function PageMarker(props: { segment: SegmentReference; children?: ReactNode }) {
	return props.children
}

/**
 * Carries staged PPR boundaries in the RSC tree so React resolves the
 * boundary elements as part of the patch payload.
 */
export function PprPatch(props: {
	id?: string
	pageId?: string
	version?: number
	boundaries?: { path: string; node: ReactNode }[]
}) {
	void props
	return null
}

/**
 * A node in the server patch tree. It is only collected client-side.
 */
export function PatchNode(props: {
	id: string
	kind: 'shell' | 'layout' | 'page'
	node?: ReactNode
	children?: ReactNode
}) {
	void props
	return null
}

/**
 * Render the page segment fetched after a shell navigation.
 */
export function SegmentSlot({
	id,
	fallback,
	children,
}: {
	id?: string
	fallback?: ReactNode
	children?: ReactNode
}) {
	const context = useContext(SegmentContext)
	const page = context?.page
	const meta = id ? context?.meta.get(id) : undefined

	if (!page) return children ?? meta?.loading ?? fallback ?? null

	return (
		<Suspense fallback={meta?.loading ?? fallback ?? children ?? null}>
			{page.root}
		</Suspense>
	)
}

/**
 * A layout slot. The shell renders its static layout until a request-time
 * layout node is available in the segment store.
 */
export function LayoutSlot(props: {
	id: string
	segment?: SegmentReference
	child?: ReactNode
	children?: ReactNode
}) {
	const context = useContext(SegmentContext)
	const patched = context?.layouts.get(props.id)

	if (patched) {
		// Request-time layout nodes have a child slot. The target subtree is
		// passed separately so the cached node does not own its descendants.
		const meta = context?.meta.get(props.id)
		let content = (
			<ChildContext.Provider value={props.child ?? null}>{patched}</ChildContext.Provider>
		)

		if (meta?.loading) {
			content = <Suspense fallback={meta.loading}>{content}</Suspense>
		}

		if (meta?.errors) {
			content = (
				<HttpExceptionBoundary components={meta.errors}>{content}</HttpExceptionBoundary>
			)
		}

		return content
	}

	return props.children ?? null
}

/**
 * Walk a decoded RSC tree, including arrays and nested segment children.
 */
function walkSegments(
	root: ReactNode,
	visit: (
		value: React.ReactElement<{
			segment?: SegmentReference
			child?: ReactNode
			children?: ReactNode
			node?: ReactNode
		}>,
	) => false | void,
) {
	if (Array.isArray(root)) {
		for (const child of root) walkSegments(child, visit)
		return
	}

	if (!isValidElement(root)) return

	const value = root as React.ReactElement<{
		segment?: SegmentReference
		child?: ReactNode
		children?: ReactNode
		node?: ReactNode
	}>

	if (visit(value) === false) return

	walkSegments(value.props.node ?? null, visit)
	walkSegments(value.props.child ?? null, visit)
	walkSegments(value.props.children ?? null, visit)
}

/**
 * The RSC reader keeps a client slot's children behind a lazy wrapper until
 * React renders the slot. Resolve that wrapper so the static page tree is
 * available to merge with the request-time patch.
 */
function resolveLazyNode(node: ReactNode): ReactNode {
	if (!node || typeof node !== 'object' || Array.isArray(node)) return node

	const lazy = node as {
		$$typeof?: unknown
		_init?: (payload: unknown) => ReactNode
		_payload?: unknown
	}

	if (lazy.$$typeof !== Symbol.for('react.lazy') || typeof lazy._init !== 'function') {
		return node
	}

	try {
		return lazy._init(lazy._payload)
	} catch {
		return null
	}
}

/**
 * Find the static page subtree embedded in a completed PPR shell.
 */
export function collectShellPage(root: ReactNode, pageId?: string | null) {
	if (!pageId) return null

	let page: ReactNode = null

	walkSegments(root, value => {
		if ((value.props as { id?: string }).id !== pageId) return

		page = resolveLazyNode(value.props.children ?? null)
		return false
	})

	return page
}

/**
 * Reuse the page rendered into the PPR shell and take only the suspended
 * subtrees from a request-time patch. Everything outside a Suspense boundary
 * is build output, so it must stay byte-for-byte stable across navigations.
 */
function isSuspenseElement(node: ReactElement) {
	if (node.type === Suspense) return true

	const type: unknown = node.type
	return (
		typeof type === 'symbol' &&
		(type as { description?: string }).description === 'react.suspense'
	)
}

function mergePageNode(staticNode: ReactNode, dynamicNode: ReactNode): ReactNode {
	if (Array.isArray(staticNode)) {
		if (!Array.isArray(dynamicNode)) return dynamicNode

		const merged = staticNode.map((child, index) =>
			index < dynamicNode.length ? mergePageNode(child, dynamicNode[index]) : child,
		)

		if (dynamicNode.length > staticNode.length) {
			merged.push(...dynamicNode.slice(staticNode.length))
		}

		return merged
	}

	if (!isValidElement(staticNode) || !isValidElement(dynamicNode)) return staticNode

	// the request patch owns the resolved suspense content
	if (isSuspenseElement(staticNode)) return dynamicNode
	if (staticNode.type !== dynamicNode.type) return dynamicNode

	const staticProps = staticNode.props as { children?: ReactNode }
	const dynamicProps = dynamicNode.props as { children?: ReactNode }

	if (!('children' in staticProps) && !('children' in dynamicProps)) return staticNode

	return cloneElement(
		staticNode,
		undefined,
		mergePageNode(staticProps.children, dynamicProps.children),
	)
}

/**
 * Merge a PPR shell page with its request-time patch.
 */
export function mergePprPage(shellPage: ReactNode, patchPage: ReactNode) {
	if (shellPage == null) return patchPage

	return mergePageNode(shellPage, patchPage)
}

/**
 * Apply staged PPR boundaries to the static page tree from the shell.
 */
function appendPath(path: string, index: number) {
	return path ? `${path}.${index}` : String(index)
}

function LazyBoundary({ payload }: { payload: Promise<ReactNode> }) {
	return use(payload)
}

function PprBoundary({ node }: { node: ReactNode }) {
	if (
		typeof node === 'object' &&
		node !== null &&
		(node as { $$typeof?: unknown }).$$typeof === Symbol.for('react.lazy')
	) {
		const payload = (node as { _payload?: Promise<ReactNode> })._payload
		if (payload) return <LazyBoundary payload={payload} />
	}

	return node
}

function renderableBoundary(node: ReactNode): ReactNode {
	if (node == null) return null
	if (typeof node === 'string' || typeof node === 'number') return node
	if (Array.isArray(node)) return node
	if (isValidElement(node)) return node

	if (
		typeof node === 'object' &&
		(node as { $$typeof?: unknown }).$$typeof === Symbol.for('react.lazy')
	) {
		return <PprBoundary node={node} />
	}

	return resolveLazyNode(node)
}

export function applyPprBoundaries(
	page: ReactNode,
	boundaries: { path: string; node: ReactNode }[],
): ReactNode {
	const byPath = new Map(boundaries.map(boundary => [boundary.path, boundary.node]))

	function replaceChildren(children: ReactNode, path: string): ReactNode {
		if (Array.isArray(children)) {
			return children.map((child, index) => replace(child, appendPath(path, index)))
		}

		if (children === undefined) return children
		return replace(children, appendPath(path, 0))
	}

	function replace(node: ReactNode, path: string): ReactNode {
		if (Array.isArray(node)) {
			return node.map((child, index) => replace(child, appendPath(path, index)))
		}

		if (!isValidElement(node)) {
			const resolved = resolveLazyNode(node)
			return resolved === node || resolved == null ? node : replace(resolved, path)
		}

		if (isSuspenseElement(node)) {
			const boundary = byPath.get(path)
			if (!boundary) return node

			return cloneElement(node, undefined, renderableBoundary(boundary))
		}

		const props = node.props as {
			'data-ppr-boundary'?: string
			children?: ReactNode
		}

		if (typeof props['data-ppr-boundary'] === 'string') {
			const boundary = byPath.get(props['data-ppr-boundary'])
			if (!boundary) return node

			return (
				<Suspense fallback={props.children ?? null}>
					{renderableBoundary(boundary)}
				</Suspense>
			)
		}
		if (!('children' in props)) return node

		return cloneElement(node, undefined, replaceChildren(props.children, path))
	}

	return replace(page, '')
}

/**
 * Check whether a patch carries staged PPR boundaries.
 */
export function hasPprPatch(root: ReactNode) {
	let found = false

	walkSegments(root, value => {
		if ((value.props as { id?: string }).id !== '__ppr_patch') return
		found = true
		return false
	})

	return found
}

/**
 * Collect the page, layout nodes and segment metadata from one patch payload.
 */
export function collectSegments(
	root: ReactNode,
	layoutIds: string[],
	pageId?: string | null,
) {
	const layouts = new Map<string, ReactNode>()
	const meta = new Map<string, SegmentMeta>()
	const targets = new Set(layoutIds)
	let page: ReactNode = null
	let ppr:
		| {
				pageId: string
				version?: number
				boundaries: { path: string; node: ReactNode }[]
		  }
		| undefined

	walkSegments(root, value => {
		const props = value.props as {
			id?: string
			pageId?: string
			version?: number
			boundaries?: { path: string; node: ReactNode }[]
		}

		if (props.id === '__ppr_patch') {
			ppr = {
				pageId: props.pageId ?? '',
				version: props.version,
				boundaries: (props.boundaries ?? []).map(boundary => ({
					path: boundary.path,
					node: boundary.node,
				})),
			}
			return false
		}

		const segment = value.props.segment
		if (!segment) return

		if (segment.meta) meta.set(segment.id, segment.meta)

		if (segment.id === pageId) {
			page = value.props.children ?? null
			return false
		}

		if (targets.has(segment.id)) {
			layouts.set(segment.id, value.props.children)
		}
	})

	return { page, layouts, meta, ppr }
}
