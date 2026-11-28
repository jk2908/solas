import { parsePayloadRowEntries, type PayloadRowEntry } from './flight.js'

type Rows = Map<string, PayloadRowEntry>
type Element = [string, unknown, unknown, Record<string, unknown>]

const reference = /\$([@L]?)([0-9a-f]+)/g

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

function collectReferences(value: unknown, rows: Rows, result: Set<string>) {
	const pending = [value]
	const seen = new Set<unknown>()
	const collected = new Set<string>()

	while (pending.length > 0) {
		const current = pending.pop()

		if (typeof current === 'string') {
			for (const match of current.matchAll(reference)) {
				const id = match[2]
				if (rows.has(id)) collected.add(id)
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
		if (row) collectReferences(row.value, rows, result)
	}
}

/**
 * Replace a PPR page patch with a dynamic-only payload for the shell page.
 * The client already has the static page rows from the shell; this payload
 * contains the request-time Suspense boundaries and the patch layouts/meta.
 */
export function stagePprPatch(patch: string, shell: string, pageId: string) {
	const patchRows = parsePayloadRowEntries(patch)
	const shellRows = parsePayloadRowEntries(shell)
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

	if (!shellPage || !patchPage || !marker) return null

	const shellSuspense: Boundary[] = []
	const patchSuspense: Boundary[] = []
	collectSuspense(shellPage[3].children, shellRows, shellSuspense)
	collectSuspense(patchPage[3].children, patchRows, patchSuspense)

	if (shellSuspense.length !== patchSuspense.length) return null
	if (
		shellSuspense.some((boundary, index) => boundary.path !== patchSuspense[index]?.path)
	) {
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

	const rows = [`0:${JSON.stringify(root)}`]

	for (const [id, row] of patchRows) {
		if (id === '0' || !reachable.has(id)) continue
		rows.push(`${id}:${row.raw}`)
	}

	return `${rows.join('\n')}\n`
}
