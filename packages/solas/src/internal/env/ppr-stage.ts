import { parsePayloadRowEntries, type PayloadRowEntry } from './flight.js'

type Rows = Map<string, PayloadRowEntry>
type Element = [string, unknown, unknown, Record<string, unknown>]

const rowId = /^[0-9a-f]+$/

function isElement(value: unknown): value is Element {
	return (
		Array.isArray(value) &&
		value[0] === '$' &&
		typeof value[1] !== 'undefined' &&
		value.length >= 4 &&
		!!value[3] &&
		typeof value[3] === 'object'
	)
}

function rowValue(type: unknown, rows: Rows) {
	if (typeof type !== 'string' || !type.startsWith('$')) return undefined
	const id = type.slice(1)
	return rows.get(id)?.value
}

function isSuspense(type: unknown, rows: Rows) {
	if (type === '$Sreact.suspense') return true
	if (typeof type !== 'string' || !type.startsWith('$')) return false

	let value = rowValue(type, rows)
	for (let depth = 0; depth < 4 && typeof value === 'string'; depth++) {
		if (value === '$Sreact.suspense') return true
		value = rowValue(value, rows)
	}

	return false
}

function findElement(
	value: unknown,
	rows: Rows,
	predicate: (element: Element) => boolean,
	seen = new Set<unknown>(),
	resolved = new Set<string>(),
): Element | null {
	if (typeof value === 'string') {
		const id = /^\$L([0-9a-f]+)$/.exec(value)?.[1]
		if (!id || resolved.has(id)) return null

		const row = rows.get(id)
		if (!row) return null

		resolved.add(id)
		return findElement(row.value, rows, predicate, seen, resolved)
	}

	if (!value || typeof value !== 'object' || seen.has(value)) return null
	seen.add(value)

	if (isElement(value)) {
		if (predicate(value)) return value

		const found = findElement(value[3], rows, predicate, seen, resolved)
		if (found) return found
	}

	if (Array.isArray(value)) {
		for (const child of value) {
			const found = findElement(child, rows, predicate, seen, resolved)
			if (found) return found
		}
		return null
	}

	for (const child of Object.values(value)) {
		const found = findElement(child, rows, predicate, seen, resolved)
		if (found) return found
	}

	return null
}

type Boundary = { path: string; element: Element }

function appendPath(path: string, index: number) {
	return path ? `${path}.${index}` : String(index)
}

function collectSuspense(value: unknown, rows: Rows, result: Boundary[]) {
	const seen = new Set<unknown>()
	const resolved = new Set<string>()

	function visitChildren(children: unknown, path: string, insideSuspense: boolean) {
		if (isElement(children)) {
			visit(children, appendPath(path, 0), insideSuspense)
			return
		}

		if (Array.isArray(children)) {
			for (let index = 0; index < children.length; index++) {
				visit(children[index], appendPath(path, index), insideSuspense)
			}
			return
		}

		if (children !== undefined) visit(children, appendPath(path, 0), insideSuspense)
	}

	function visit(value: unknown, path: string, insideSuspense: boolean) {
		if (typeof value === 'string') {
			const id = /^\$L([0-9a-f]+)$/.exec(value)?.[1]
			if (!id || resolved.has(id)) return

			const row = rows.get(id)
			if (!row) return

			resolved.add(id)
			visit(row.value, path, insideSuspense)
			return
		}

		if (!value || typeof value !== 'object' || seen.has(value)) return
		seen.add(value)

		if (isElement(value)) {
			const suspense = isSuspense(value[1], rows)

			if (suspense && !insideSuspense) {
				result.push({ path, element: value })
				return
			}

			visitChildren(value[3].children, path, insideSuspense || suspense)
			return
		}

		if (Array.isArray(value)) {
			for (let index = 0; index < value.length; index++) {
				visit(value[index], appendPath(path, index), insideSuspense)
			}
			return
		}

		for (const child of Object.values(value)) {
			visit(child, path, insideSuspense)
		}
	}

	visit(value, '', false)
}

function pageElement(
	value: unknown,
	rows: Rows,
	pageId: string,
	kind: 'shell' | 'patch',
) {
	return findElement(value, rows, element => {
		const props = element[3]

		if (kind === 'shell') {
			return props.id === pageId && props.children !== undefined
		}

		const segment = props.segment as { id?: unknown } | undefined
		return segment?.id === pageId
	})
}

/**
 * Find the loading fallback surrounding the page slot. The PPR shell keeps the
 * route Suspense boundary, but the page slot is already resolved, so the
 * fallback must be copied onto the slot before the page is stripped.
 */
function pageFallback(
	value: unknown,
	rows: Rows,
	pageId: string,
	fallback?: unknown,
	seen = new Set<unknown>(),
	resolved = new Set<string>(),
): unknown {
	if (typeof value === 'string') {
		const id = /^\$L([0-9a-f]+)$/.exec(value)?.[1]
		if (!id || resolved.has(id)) return undefined

		const row = rows.get(id)
		if (!row) return undefined

		resolved.add(id)
		return pageFallback(row.value, rows, pageId, fallback, seen, resolved)
	}

	if (!value || typeof value !== 'object' || seen.has(value)) return undefined
	seen.add(value)

	if (isElement(value)) {
		const props = value[3]

		if (props.id === pageId) return fallback

		const nextFallback = isSuspense(value[1], rows) ? props.fallback : fallback
		const fromChildren = pageFallback(
			props.children,
			rows,
			pageId,
			nextFallback,
			seen,
			resolved,
		)
		if (fromChildren !== undefined) return fromChildren

		return pageFallback(props.child, rows, pageId, nextFallback, seen, resolved)
	}

	if (Array.isArray(value)) {
		for (const child of value) {
			const found = pageFallback(child, rows, pageId, fallback, seen, resolved)
			if (found !== undefined) return found
		}
		return undefined
	}

	for (const child of Object.values(value)) {
		const found = pageFallback(child, rows, pageId, fallback, seen, resolved)
		if (found !== undefined) return found
	}

	return undefined
}

function collectReferences(value: unknown, rows: Rows, result: Set<string>) {
	const pending = [value]
	const seen = new Set<unknown>()
	const collected = new Set<string>()

	while (pending.length > 0) {
		const current = pending.pop()

		if (typeof current === 'string') {
			for (const match of current.matchAll(/\$([@L]?)([0-9a-f]+)/g)) {
				collected.add(match[2])
			}
			continue
		}

		if (!current || typeof current !== 'object' || seen.has(current)) continue
		seen.add(current)

		if (Array.isArray(current)) {
			pending.push(...current)
			continue
		}

		pending.push(...Object.values(current))
	}

	for (const id of collected) {
		if (result.has(id)) continue
		result.add(id)

		const row = rows.get(id)
		if (row) collectReferences(row.raw, rows, result)
	}
}

type Prepared = {
	root: Record<string, unknown>
	reachable: Set<string>
}

/**
 * Build the staged root and the set of rows it needs. This mutates the parsed
 * patch rows, so callers must only use it after confirming they will stage.
 */
function collectPageBoundaryPaths(page: string) {
	const rows = parsePayloadRowEntries(page)
	const root = rows.get('0')?.value
	const paths: string[] = []

	if (!root || typeof root !== 'object') return paths

	function visit(value: unknown, path: string, seen = new Set<unknown>()): void {
		if (!value || typeof value !== 'object' || seen.has(value)) return
		seen.add(value)

		if (isElement(value)) {
			if (typeof value[3]['data-ppr-boundary'] === 'string') {
				paths.push(value[3]['data-ppr-boundary'])
				return
			}

			const children = value[3].children
			if (isElement(children)) {
				visit(children, appendPath(path, 0), seen)
			} else if (Array.isArray(children)) {
				for (let index = 0; index < children.length; index++) {
					visit(children[index], appendPath(path, index), seen)
				}
			} else if (children !== undefined) {
				visit(children, appendPath(path, 0), seen)
			}
			return
		}

		if (Array.isArray(value)) {
			for (let index = 0; index < value.length; index++) {
				visit(value[index], appendPath(path, index), seen)
			}
			return
		}

		for (const child of Object.values(value)) visit(child, path, seen)
	}

	visit(root, '')
	return paths
}

function prepareStagedPatch(
	patchRows: Rows,
	shellRows: Rows,
	pageId: string,
	pageArtifact?: string | null,
): Prepared | null {
	const patchRoot = patchRows.get('0')?.value
	const shellRoot = shellRows.get('0')?.value

	if (!patchRoot || typeof patchRoot !== 'object') return null
	if (!shellRoot || typeof shellRoot !== 'object') return null

	const shellPage = pageElement(shellRoot, shellRows, pageId, 'shell')
	const patchPage = pageElement(patchRoot, patchRows, pageId, 'patch')
	const marker = findElement(
		patchRoot,
		patchRows,
		element => element[3].id === '__ppr_patch',
	)

	if (!patchPage || !marker) return null

	const shellSuspense: Boundary[] = []
	const patchSuspense: Boundary[] = []
	collectSuspense(patchPage[3].children, patchRows, patchSuspense)

	let shellPaths: string[]

	if (pageArtifact) {
		shellPaths = collectPageBoundaryPaths(pageArtifact)
	} else {
		if (!shellPage) return null
		collectSuspense(shellPage[3].children, shellRows, shellSuspense)
		shellPaths = shellSuspense.map(boundary => boundary.path)
	}

	if (shellPaths.length !== patchSuspense.length) return null
	if (shellPaths.some((path, index) => path !== patchSuspense[index]?.path)) {
		return null
	}

	// keep the page marker metadata but remove the request-time page subtree
	patchPage[3].children = null
	marker[3].pageId = pageId
	marker[3].version = 1
	marker[3].boundaries = patchSuspense.map(boundary => ({
		path: boundary.path,
		node: boundary.element[3].children,
	}))

	const root = patchRoot as Record<string, unknown>
	const reachable = new Set<string>()
	collectReferences(root, patchRows, reachable)

	return { root, reachable }
}

/**
 * Extract the static page tree from a PPR shell as a standalone RSC payload.
 * Its root is the page itself, so the client can decode it without going
 * through the SegmentSlot client slot.
 */
function replacePageBoundaries(value: unknown, rows: Rows, path: string): unknown {
	if (typeof value === 'string' || !value || typeof value !== 'object') return value

	if (Array.isArray(value)) {
		if (isElement(value)) {
			if (isSuspense(value[1], rows)) {
				return [
					'$',
					'div',
					value[2],
					{
						'data-ppr-boundary': path,
						children: value[3].fallback ?? null,
					},
				]
			}

			const props = { ...value[3] }

			if ('children' in props) {
				props.children = replacePageChildren(props.children, rows, path)
			}

			return ['$', value[1], value[2], props]
		}

		return value.map((child, index) =>
			replacePageBoundaries(child, rows, appendPath(path, index)),
		)
	}

	return value
}

function replacePageChildren(children: unknown, rows: Rows, path: string): unknown {
	if (isElement(children)) {
		return replacePageBoundaries(children, rows, appendPath(path, 0))
	}

	if (Array.isArray(children)) {
		return children.map((child, index) =>
			replacePageBoundaries(child, rows, appendPath(path, index)),
		)
	}

	if (children !== undefined) {
		return replacePageBoundaries(children, rows, appendPath(path, 0))
	}

	return children
}

/**
 * Remove the static page subtree from a PPR shell. The page slot remains so
 * the client can render its loading fallback, but no page rows are sent in the
 * shell. Row order is preserved: the RSC client expects the root row in its
 * original stream position.
 */
export function stripPageFromShell(shell: string, pageId?: string) {
	const rows = parsePayloadRowEntries(shell)
	const root = rows.get('0')?.value

	if (!root || typeof root !== 'object') return null

	const shellRoot = root as Record<string, unknown>
	const segments = shellRoot.segments as { page?: unknown } | undefined
	const resolvedPageId =
		pageId ?? (typeof segments?.page === 'string' ? segments.page : undefined)

	if (!resolvedPageId) return null

	const page = pageElement(root, rows, resolvedPageId, 'shell')
	if (!page) return null

	const fallback = pageFallback(root, rows, resolvedPageId)
	if (fallback !== undefined) page[3].fallback = fallback

	page[3].children = null

	const rootRow = rows.get('0')
	if (rootRow) {
		rootRow.raw = JSON.stringify(root)
		rootRow.value = root
	}

	const reachable = new Set<string>()
	collectReferences(root, rows, reachable)

	const output: string[] = []

	for (const [id, row] of rows) {
		if (id !== '0' && !reachable.has(id)) continue
		output.push(`${id}:${row.raw}`)
	}

	return `${output.join('\n')}\n`
}

export function extractPagePayload(shell: string, pageId?: string) {
	const rows = parsePayloadRowEntries(shell)
	const root = rows.get('0')?.value

	if (!root || typeof root !== 'object') return null

	const shellRoot = root as Record<string, unknown>
	const segments = shellRoot.segments as { page?: unknown } | undefined
	const resolvedPageId =
		pageId ?? (typeof segments?.page === 'string' ? segments.page : undefined)

	if (!resolvedPageId) return null

	const shellPage = pageElement(root, rows, resolvedPageId, 'shell')
	if (!shellPage) return null

	const pageReference = shellPage[3].children
	const pageRow =
		typeof pageReference === 'string'
			? /^\$L([0-9a-f]+)$/.exec(pageReference)?.[1]
			: undefined
	const pageValue = pageRow ? rows.get(pageRow)?.value : pageReference

	if (pageValue === undefined) return null

	const pageTree = replacePageBoundaries(pageValue, rows, '')
	const reachable = new Set<string>()
	collectReferences(pageTree, rows, reachable)

	const output = [`0:${JSON.stringify(pageTree)}`]

	for (const [id, row] of rows) {
		if (id === '0' || !reachable.has(id)) continue
		output.push(`${id}:${row.raw}`)
	}

	return `${output.join('\n')}\n`
}

/**
 * Replace a PPR page patch with a dynamic-only payload for the shell page.
 * The client already has the static page rows from the shell; this payload
 * contains the request-time Suspense boundaries and the patch layouts/meta.
 */
export function stagePprPatch(
	patch: string,
	shell: string,
	pageId: string,
	pageArtifact?: string | null,
) {
	const patchRows = parsePayloadRowEntries(patch)
	const shellRows = parsePayloadRowEntries(shell)
	const prepared = prepareStagedPatch(patchRows, shellRows, pageId, pageArtifact)

	if (!prepared) return null

	const rows = [`0:${JSON.stringify(prepared.root)}`]

	for (const [id, row] of patchRows) {
		if (id === '0' || !prepared.reachable.has(id)) continue
		rows.push(`${id}:${row.raw}`)
	}

	return `${rows.join('\n')}\n`
}

/**
 * Stream the staged view of a patch. Rows are held only until the page and
 * boundary structure can be identified, then reachable rows are forwarded as
 * they arrive. Static page rows are dropped.
 */
export function stagePprPatchStream(
	source: ReadableStream<Uint8Array>,
	shell: string,
	pageId: string,
	pageArtifact?: string | null,
) {
	const shellRows = parsePayloadRowEntries(shell)
	const encoder = new TextEncoder()
	const decoder = new TextDecoder()
	const patchRows = new Map<string, PayloadRowEntry>()
	const lines: { id: string; raw: string }[] = []
	let buffer = ''
	let prepared: Prepared | null = null

	function write(controller: ReadableStreamDefaultController<Uint8Array>, value: string) {
		controller.enqueue(encoder.encode(`${value}\n`))
	}

	function forward(
		controller: ReadableStreamDefaultController<Uint8Array>,
		id: string,
		raw: string,
	) {
		if (id === '0' || !prepared?.reachable.has(id)) return

		write(controller, `${id}:${raw}`)

		const row = patchRows.get(id)
		if (row) collectReferences(row.raw, patchRows, prepared.reachable)
	}

	function addLine(
		line: string,
		controller: ReadableStreamDefaultController<Uint8Array>,
	) {
		const separator = line.indexOf(':')
		if (separator <= 0) return

		const id = line.slice(0, separator)
		if (!rowId.test(id)) return

		const raw = line.slice(separator + 1)
		const entry = parsePayloadRowEntries(`${id}:${raw}`).get(id)
		if (!entry) return

		patchRows.set(id, entry)
		lines.push({ id, raw })

		if (prepared) {
			forward(controller, id, raw)
			return
		}

		const next = prepareStagedPatch(patchRows, shellRows, pageId, pageArtifact)
		if (!next) return

		prepared = next
		write(controller, `0:${JSON.stringify(prepared.root)}`)

		for (const row of lines) {
			forward(controller, row.id, row.raw)
		}
	}

	return new ReadableStream<Uint8Array>({
		async start(controller) {
			const reader = source.getReader()

			try {
				while (true) {
					const { done, value } = await reader.read()

					if (done) break

					buffer += decoder.decode(value, { stream: true })
					let separator: number

					while ((separator = buffer.indexOf('\n')) >= 0) {
						const line = buffer.slice(0, separator)
						buffer = buffer.slice(separator + 1)
						addLine(line, controller)
					}
				}

				buffer += decoder.decode()
				if (buffer) addLine(buffer, controller)

				// Staging could not identify the page structure. Replay the
				// original patch so the client can use its full-page merge.
				if (!prepared) {
					for (const row of lines) write(controller, `${row.id}:${row.raw}`)
				}

				controller.close()
			} catch (error) {
				controller.error(error)
			}
		},
	})
}
