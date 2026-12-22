# Solas

Solas is a minimal React meta-framework powered by Vite, created for experimenting with routing, streaming, and prerendering with React Server Components.

Solas is experimental and under active development, so expect rough edges.

## Install

Solas requires **Vite 8** (which uses Rolldown as the bundler).

```sh
npm install @jk2908/solas react react-dom react-server-dom-webpack vite@^8
npm install -D @vitejs/plugin-react@^6 typescript
```

## Use

Create a Vite config that registers Solas.

```ts
import { defineConfig } from 'vite'

import solas from '@jk2908/solas'
import react from '@vitejs/plugin-react'

export default defineConfig({
	plugins: [solas(), react()],
})
```

Platform deployment is configured with the `adapter` option, which registers the platform's plugins alongside Solas's own instead of adding them to the plugins array:

```ts
import { defineConfig } from 'vite'

import solas from '@jk2908/solas'
import cloudflare from '@jk2908/solas/adapters/cloudflare'
import react from '@vitejs/plugin-react'

export default defineConfig({
	plugins: [solas({ adapter: cloudflare() }), react()],
})
```

## Structure

Put your routes in `app/`.

```text
app/
	+layout.tsx
	+page.tsx
	+middleware.ts
	+loading.tsx
	+401.tsx
	+403.tsx
	+404.tsx
	+500.tsx
	about/
		+layout.tsx
		+page.tsx
	api/
		+endpoint.ts
	posts/
		[id]/
			+page.tsx
```

Use these filename conventions:

- `+layout.tsx`: shared layout for a route branch.
- `+page.tsx`: page component for a route.
- `+endpoint.ts`: request handler. Can be placed in any folder and responds to all HTTP methods for its route path.
- `+middleware.ts`: middleware that runs for the current route branch and is inherited by child routes. Parent and child middleware stack together. Call `next()` to continue, or `next(request)` to pass a replacement request with different headers downstream.
- Endpoints and middleware also accept the ESM extensions `.mts` and `.mjs`.
- `+loading.tsx`: loading fallback inherited by child routes.
- `+401.tsx`: boundary for unauthorised responses in the current route branch and its children.
- `+403.tsx`: boundary for forbidden responses in the current route branch and its children.
- `+404.tsx`: boundary for not found responses in the current route branch and its children.
- `+500.tsx`: boundary for server errors in the current route branch and its children.

Nested folders create nested routes. Dynamic segments use `[param]`. Catch-all segments use `[...param]`; optional catch-all segments use `[[...param]]` and also match the parent path.

Status boundaries follow the same override pattern as layouts: a child route uses the nearest matching boundary file above it, and a more specific boundary replaces a parent one.

If a route has both `+page.tsx` and `+endpoint.ts`, Solas selects the GET handler by `Accept` header:

- `Accept: text/html` or `text/x-component`: render `+page.tsx`
- other GET requests (for example `application/json`): run `+endpoint.ts` `GET`

Non-GET methods (`POST`, `PUT`, `PATCH`, `DELETE`) always run `+endpoint.ts`.

### Route Groups

Wrap a directory name in parentheses to group routes without adding a URL segment:

```text
app/
	+layout.tsx
	(marketing)/
		+layout.tsx
		about/+page.tsx        -> /about
		pricing/+page.tsx      -> /pricing
	(app)/
		+layout.tsx
		dashboard/+page.tsx    -> /dashboard
```

Groups inherit `+layout`, `+loading`, `+401`, `+403`, `+404`, `+500` and `+middleware` like any other directory. A group never creates a route by itself, so it needs a `+page` or `+endpoint` at or below it. The root `app/+layout.tsx` is still required as the app shell.

Group names must start with a letter or number and may contain letters, numbers, dots, underscores and hyphens. Two routes must not produce the same URL, or the same dynamic shape with different parameter names; the build fails with both file paths. A page and an endpoint may still share a URL, as before.

## Client Routing

Import client navigation helpers from `@jk2908/solas/router`.

```tsx
import { Link, useRouter } from '@jk2908/solas/router'
```

Solas generates route types for your app. `Link` and `router.go(...)` use those generated route types for autocomplete and type checking:

```tsx
<Link href="/posts" />
<Link href="/p/:id" params={{ id: 'post-1' }} />

await router.go('/posts')
await router.go('/p/:id', { params: { id: 'post-1' } })
```

That gives you autocomplete for known paths, required params for dynamic routes, and typed query and navigation options.

Pass a concrete path when it is already resolved. In that form `params` are not used; typed `Link` and `router.go(...)` only accept `params` with a route pattern like `/p/:id`.

If the target already contains a query string and you also pass `query`, Solas merges them. Existing query entries are kept unless you override the same key in `query`, and explicit `query` values win:

```tsx
<Link href={`/p/${post.id}?tab=summary`} query={{ draft: true, tab: 'full' }} />
```

That resolves to `/p/${post.id}?tab=full&draft=true`.

Use `Link` for same-origin app navigation. Prefetching is opt-in:

```tsx
<Link href="/posts">Posts</Link>
<Link href="/posts" prefetch="intent">Prefetch on focus or touch</Link>
<Link href="/posts" prefetch="hover">Prefetch on hover</Link>
<Link href="/posts" prefetch="viewport">Prefetch when visible</Link>
<Link href="/posts" prefetch="auto">Hover or intent, depending on input</Link>
<Link href="/p/:id" params={{ id: 'post-1' }}>Typed params</Link>
```

`prefetch={false}` is the default. `intent` prefetches on focus or touch, `hover` after a short mouse hover, `viewport` when the link enters the viewport, and `auto` uses hover on hover-capable devices and intent otherwise. Prefetches are skipped for hidden pages, save-data connections and 2G/slow-2G. Nothing is prefetched unless you opt in with `Link` or call `router.prefetch(...)`.

- Fully prerendered routes prefetch their complete payload and stay cached until the byte budget evicts them.
- Dynamic routes prefetch their complete payload only in `all` mode, where it remains reusable until `router.cache.ttl` expires.
- PPR routes prefetch their static shell and page artifact in `prerendered` mode. `all` mode also prefetches the request-time page/layout patch.

A successful PPR navigation also caches its shell, so revisiting the route can commit instantly. PPR page patches stay reusable for 30 seconds. A PPR route that produced a full prerender artifact is treated as full for prefetching and caching.

The router cache uses `prerendered` mode by default in production and is disabled in development. Set `router.cache.mode` to `all` or `prerendered` to exercise prefetching and caching in development, or to `off` to disable them in production.

Use `useRouter()` inside client components for programmatic navigation, prefetching, and refreshing the current route:

```tsx
'use client'

import { useRouter } from '@jk2908/solas/router'

export function Controls() {
	const router = useRouter()

	return (
		<>
			<button type="button" onClick={() => router.go('/posts')}>
				Go to posts
			</button>

			<button type="button" onMouseEnter={() => router.prefetch('/posts')}>
				Prefetch posts
			</button>

			<button type="button" onClick={() => router.evict('/posts')}>
				Invalidate cached posts
			</button>

			<button type="button" onClick={() => router.refresh()}>
				Refresh current route
			</button>
		</>
	)
}
```

`router.go(...)` and `router.refresh()` both return promises, so you can `await` either of them when you need to sequence work after navigation completes:

```tsx
const finalPath = await router.go('/posts')

await router.refresh()
```

`router.evict(path)` removes the cached route and page segment for a path and clears all cached layout nodes. It does not navigate, refetch, or update other tabs. The next navigation to that path fetches fresh data.

Use `revalidatePath` from a Server Action to invalidate page or layout data:

```ts
import { revalidatePath } from '@jk2908/solas/server'

revalidatePath('/posts')
revalidatePath('/posts', 'layout')
```

Paths may be literal or dynamic route patterns such as `/posts/[slug]` or `/posts/:slug`. Page scope evicts matching pages. Layout scope also evicts layouts and descendants. Invalidation is shared across tabs. `revalidatePath` is only available from Server Actions. Use `router.refresh()` after a Route Handler request when the current route must refetch immediately.

`router.refresh()` always refreshes the current browser location at the moment you call it. If you call it after `await router.go('/posts')`, it refreshes `/posts` (or the final redirected path).

`router.go(...)` accepts route params and query values using the same typed route rules as `Link`:

```tsx
await router.go('/p/:id', {
	params: { id: 'post-2' },
	query: { draft: true },
})
```

`Route.Metadata` and `Route.StaticParams` reuse those generated types in page exports.

`router.refresh()` clears the cached RSC response for the current path and fetches a fresh payload, so it is most useful for routes that render request-time data. `router.isNavigating` exposes pending client-side navigation state.

### Route announcements

Client-side navigation resets focus to the document body. Add `Announcer` once inside the root layout's `<body>` to announce each new page title through a screen-reader only live region:

```tsx
import { Announcer } from '@jk2908/solas/router'
;<body>
	{children}
	<Announcer />
</body>
```

Navigation manages scroll for you: `Link` and `router.go(...)` scroll to the top of the new route, or to the target element when the URL has a hash. Back and forward restore the position each history entry was left at. Override this with the `scroll` option:

```tsx
await router.go('/search', { query: { q }, scroll: 'none' })

<Link href="/results" scroll="none">
	Keep position
</Link>
```

`scroll` accepts `'top'` (the default), `'none'` to leave the position untouched, or `{ restore: y }` to restore a specific offset.

## Redirects

Use `redirect` during rendering or from a Server Action:

```tsx
import { redirect } from '@jk2908/solas/navigation'

redirect('/login')
redirect('/login', { status: 301, type: 'replace' })
redirect('https://example.com', { type: 'push' })
```

`status` defaults to `307` and accepts `301`, `302`, `307`, or `308`. `type` defaults to `replace` and controls the browser history entry when Solas handles the redirect as a client navigation. Server Actions default to `push` when `type` is omitted.

When a redirect happens before the response starts streaming, Solas returns an HTTP redirect. Client navigation follows it without a full document load. If rendering has already started streaming, Solas emits a meta refresh instead, because the response status has already been sent.

In a Server Action, JavaScript clients navigate without a full page load. Progressive-enhancement form submissions use a `303` redirect.

`redirect` throws a control-flow error. Call it outside `try/catch` blocks, or re-throw the error from the catch block.

## Config

All Solas options are passed to `solas()` inside `defineConfig`.

### `url`

Use `url` to set the public origin for your app. It is optional.

Solas resolves the origin in this order:

- the `url` option passed to `solas()`
- `VITE_APP_URL`
- the Vite dev server `host` and `port` (defaults to `http://localhost:8787`)

The resolved origin is exposed to your app as `import.meta.env.VITE_APP_URL` and is used for build-time prerender requests and `sitemap` URLs. When `url` is set, it is also used as a trusted origin for CSRF.

The active adapter's name is exposed as `import.meta.env.SOLAS_ADAPTER`, so your app can branch on the platform it is deployed to.

You usually only need `url` in production, where the Vite dev server origin is meaningless. For example, to generate a `sitemap.xml` with real URLs:

```ts
export default defineConfig(({ mode }) => ({
	plugins: [
		solas({
			url: mode === 'production' ? 'https://example.com' : undefined,
			sitemap: true,
		}),
	],
}))
```

If you prefer an environment variable, set `VITE_APP_URL` instead:

```sh
VITE_APP_URL=https://example.com
```

Set the development port with Vite's `server.port`:

```ts
export default defineConfig({
	server: {
		port: 4000,
	},
	plugins: [solas(), react()],
})
```

Beyond sitemap URLs, the resolved origin is used to write a `<link rel="canonical">` into each document's head (unless a route declares its own canonical link in `metadata`).

### `preloadClientChunks`

Use `preloadClientChunks` to emit low-priority `<link rel="modulepreload">` hints for the client entry and route-specific client chunks.

Default: `true`

```ts
export default defineConfig({
	plugins: [
		solas({
			preloadClientChunks: false,
		}),
	],
})
```

### `precompress`

Use `precompress` to control whether Solas writes compressed browser-served build assets (like `.js`, `.css`, etc.).

This does not control dynamic HTML, RSC, or PPR response compression. The Node runtime negotiates `br` or `gzip` for compressible streamed responses automatically. Cloudflare compresses eligible Worker responses at the platform layer, so the Worker adapter does not add its own content encoding.

Default: `false`

```ts
export default defineConfig({
	plugins: [
		solas({
			precompress: false,
		}),
	],
})
```

### `router.cache.mode`

Use `router.cache.mode` to choose which client payloads are cached and prefetched. Caching is enabled in production and disabled in development by default.

Default: `prerendered` in production, `off` in development

```ts
export default defineConfig({
	plugins: [
		solas({
			router: {
				cache: {
					mode: 'all',
				},
			},
		}),
	],
})
```

Valid values:

| Mode          | Caches                                                                                                                                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `all`         | Full payloads, PPR shells, PPR page artifacts, request-time PPR patches, static layouts, and dynamic route payloads. Dynamic payloads expire after `router.cache.ttl`; PPR page patches expire after 30 seconds. |
| `prerendered` | Full payloads, PPR shells, PPR page artifacts, and static layouts. Request-time PPR patches and dynamic route payloads are not retained.                                                                         |
| `full-only`   | Fully prerendered payloads only.                                                                                                                                                                                 |
| `off`         | Nothing. Prefetching and all client payload caches are disabled.                                                                                                                                                 |

`mode` must be one of `all`, `prerendered`, `full-only`, or `off`.

### `router.cache.maxBytes`

Use `router.cache.maxBytes` to set the client-side route cache byte budget. When the budget is exceeded, the least recently used resolved entries are evicted.

Default: `8388608` (8 MiB)

```ts
export default defineConfig({
	plugins: [
		solas({
			router: {
				cache: {
					maxBytes: 16 * 1024 * 1024,
				},
			},
		}),
	],
})
```

`maxBytes` must be a positive integer.

### `router.cache.maxLayoutEntries`

Use `router.cache.maxLayoutEntries` to bound independently cached layout nodes. The least recently used layout is evicted when the limit is exceeded.

Default: `100`

```ts
export default defineConfig({
	plugins: [
		solas({
			router: {
				cache: {
					maxLayoutEntries: 50,
				},
			},
		}),
	],
})
```

`maxLayoutEntries` must be a positive integer.

### `router.cache.routeMap`

Use `router.cache.routeMap` to control the generated client route-mode map. The map contains page route patterns and their declared prefetch modes; it does not include endpoints, parameter values, or source paths.

It accepts `true`, `false`, or an object with `max` and `filter` options.

Default: `true`

The map is always omitted when `router.cache.mode` is `off`.

```ts
export default defineConfig({
	plugins: [
		solas({
			router: {
				cache: {
					routeMap: false,
				},
			},
		}),
	],
})
```

Use the object form to bound the map or exclude route patterns:

```ts
export default defineConfig({
	plugins: [
		solas({
			router: {
				cache: {
					routeMap: {
						max: 500,
						filter: route => !route.startsWith('/admin'),
					},
				},
			},
		}),
	],
})
```

`max` defaults to `1000` and must be a positive integer. If the route graph exceeds the limit, the map is omitted and prefetching falls back to request-time route detection. `filter` receives the route pattern, not a concrete path.

### `router.cache.ttl`

Use `router.cache.ttl` to control how long dynamically rendered route payloads remain reusable. This applies to prefetched and directly navigated dynamic routes in `all` mode. Fully prerendered routes do not expire.

Default: `60000` (60 seconds)

```ts
export default defineConfig({
	plugins: [
		solas({
			router: {
				cache: {
					ttl: 30_000,
				},
			},
		}),
	],
})
```

`ttl` must be a positive integer.

### `prerender`

Use `prerender` to set the default prerender mode for the app. Valid values are `full`, `ppr`, and `false`.

Default: `false`

- `false`: do not prerender the route.
- `full`: render the full route to HTML at build time.
- `ppr`: prerender a static shell and defer dynamic regions to request time.

```ts
export default defineConfig({
	plugins: [
		solas({
			prerender: 'ppr',
		}),
	],
})
```

This value is only the default. Route files can override it with `export const prerender = ...`, and the nearest explicit export wins.

```ts
// vite.config.ts
export default defineConfig({
	plugins: [solas({ prerender: 'full' })],
})
```

```tsx
// app/about/+layout.tsx
export const prerender = 'ppr'
```

```tsx
// app/about/team/+page.tsx
export const prerender = false
```

In that example, the app default is `full`, the `about` layout overrides it to `ppr`, and the page overrides it again to `false`.

For dynamic routes, prerendering uses the staticParams you export from the page:

```tsx
export const staticParams = () => [{ id: 'post-1' }, { id: 'post-2' }]
export const prerender = 'full'
```

In `ppr` mode, Solas prerenders the shell and lets you defer parts of the tree to request time.

Use `dynamic()` inside a Suspense boundary to mark a subtree as request-time only:

```tsx
import { Suspense } from 'react'

import { dynamic } from '@jk2908/solas/server'

export const prerender = 'ppr'

export default function Page() {
	return (
		<Suspense fallback={<div>Loading...</div>}>
			<Ts />
		</Suspense>
	)
}

async function Ts() {
	await dynamic()
	return <div>{Date.now()}</div>
}
```

During prerender, `dynamic()` suspends so the nearest Suspense fallback is written into the static shell. At request time, the deferred content resolves normally.

On client navigation, Solas loads the static layout shell without its page rows, keeps the current page mounted, and sends only the request-time Suspense boundaries. The page itself comes from a standalone `page.rsc` artifact, so the client decodes it directly without unwrapping the shell client slot. Values outside a Suspense boundary therefore stay fixed at their build-time values, while the content inside each boundary is replaced by the request-time render. Boundaries resolve independently as their rows stream in, so a fast boundary does not wait for a slower one. The page still renders on the server to resolve those boundaries; static page rows are not shipped inside the shell.

If you call `dynamic()` outside `ppr` mode, Solas does not defer that subtree. In `full` mode it logs a warning and the component still renders at build time.

`headers()`, `cookies()`, and `url()` also mark the current render path as dynamic, so they should be treated the same way when you are building a `ppr` shell.

Direct conditional `dynamic()` calls and conditional calls through local helpers in PPR layouts fail the build. Imported helpers are not detected; avoid request-time work in PPR layouts or set `prerender = false` for the route.

### `metadata`

Use `metadata` to set default document metadata.

```ts
export default defineConfig({
	plugins: [
		solas({
			metadata: {
				title: '%s - Solas',
				meta: [
					{
						name: 'description',
						content: 'My Solas app',
					},
				],
			},
		}),
	],
})
```

This is also only the default. Route metadata is merged in order, so config metadata can be extended or overridden by the shell, layouts, page, and status boundaries. The later, more specific route metadata wins for titles and duplicate tags.

```tsx
// vite.config.ts
solas({
	metadata: {
		title: '%s - Solas',
	},
})

// app/+layout.tsx
export const metadata = {
	title: 'Docs',
}

// app/guides/+page.tsx
export const metadata = {
	title: 'Routing',
}
```

In that example, the final page title becomes `Routing - Solas`.

### `trailingSlash`

Use `trailingSlash` to set the app-wide URL policy.

Default: `never`

- `never`: `/about/` redirects to `/about`
- `always`: `/about` redirects to `/about/`
- `ignore`: both forms resolve without a canonical redirect

This is a global setting in `solas()`. Solas does not read `trailingSlash` from route files.

Prerendered output follows the same policy. `always` writes route HTML as `about/index.html`, while `never` and `ignore` write it as `about.html`.

```ts
export default defineConfig({
	plugins: [
		solas({
			trailingSlash: 'always',
		}),
	],
})
```

### `trustedOrigins`

Use `trustedOrigins` to allow specific origins to make cross-origin browser submissions to your app.

Default: `[]`

By default, only same-origin browser requests are allowed. Add a trusted origin when a third-party service needs to submit through the user's browser, such as a payment gateway or identity provider.

This setting controls which cross-origin browser sources are allowed for unsafe requests. See Security > CSRF for enforcement details.

Each value must be a complete origin including protocol:

```ts
export default defineConfig({
	plugins: [
		solas({
			trustedOrigins: ['https://payments.example.com', 'https://login.example.com'],
		}),
	],
})
```

Only add origins you completely trust.

### `headers`

Use `headers` to add response headers to every response Solas serves: documents, RSC payloads, endpoints, and static assets. Configured headers override the default security headers.

```ts
solas({
	headers: {
		'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
		'X-Content-Type-Options': 'nosniff',
		'Referrer-Policy': 'strict-origin-when-cross-origin',
		'Content-Security-Policy': "default-src 'self'",
	},
})
```

Pass a function to vary the headers per request. The function can be async. Configured headers win over any header Solas sets, except that a `Content-Security-Policy` on the request takes precedence over a configured one. See [Security > CSP](#csp) for the nonce pattern.

### `security`

On server runtimes, security defaults are enabled in production and development. They add common security response headers, limit request bodies to 1 MiB, and time out requests after 30 seconds. HSTS is added only for HTTPS production responses.

```ts
solas({
	security: {
		headers: false,
		bodyLimitBytes: 256 * 1024,
		requestTimeoutMs: 10_000,
	},
})
```

Set `bodyLimitBytes` or `requestTimeoutMs` to `Number.POSITIVE_INFINITY` to disable that limit. Set `headers` to `false` to turn off the default security headers. Top-level `headers` and `csp` configuration still apply separately.

By default, Solas also removes any `Server` response header it receives. A host or CDN may add its own header later.

To disable all framework security defaults in one go, import `UNSAFE_DEFAULTS` from `@jk2908/solas/security`:

```ts
import { UNSAFE_DEFAULTS } from '@jk2908/solas/security'

solas({
	security: UNSAFE_DEFAULTS,
})
```

### `onEndpointError`

Use `onEndpointError` to observe or replace endpoint failures. It receives the thrown error and request. Return a `Response` to replace the default JSON response; return `undefined` to use the default.

```ts
solas({
	onEndpointError(error, req) {
		console.error(req.method, req.url, error)
	},
})
```

### `sitemap`

Use `sitemap` to generate a `sitemap.xml` at build time.

Default: `false`

When enabled, Solas writes a sitemap containing all routes with deterministic URLs: static routes, prerendered routes, and dynamic routes resolved via `staticParams`. The origin for each URL comes from the resolved origin (see Config > `url`).

```ts
export default defineConfig(({ mode }) => ({
	plugins: [
		solas({
			url: mode === 'production' ? 'https://example.com' : undefined,
			sitemap: true,
		}),
	],
}))
```

Routes with dynamic segments (`[id]`) or catch-all segments (`[...param]`) are only included if they export `params` and `prerender`.

To add routes that Solas cannot discover automatically (for example, catch-all routes backed by a CMS), pass an object with a `routes` function. The function receives the auto-discovered routes and returns the final list:

```ts
export default defineConfig({
	plugins: [
		solas({
			sitemap: {
				async routes(existing) {
					const posts = await getPosts()
					return [...existing, ...posts.map(p => `/blog/${p.slug}`)]
				},
			},
		}),
	],
})
```

The `routes` function can be async. The callback also lets you filter routes:

```ts
sitemap: {
	routes: (r) => r.filter(route => !route.startsWith('/admin')),
}
```

The sitemap is written to the build output directory and served at `/sitemap.xml`. When enabled, Solas also writes a `robots.txt` (served at `/robots.txt`) that points at the sitemap, unless a `robots.txt` is provided in the public directory.

### `logger.level`

Use `logger.level` to control internal Solas logging.

Default: `info`

Valid values are `debug`, `info`, `warn`, `error`, and `fatal`. This controls Solas's internal logging only, not your app's logging or the build and preview status output.

```ts
export default defineConfig({
	plugins: [
		solas({
			logger: {
				level: process.env.NODE_ENV === 'production' ? 'fatal' : 'info',
			},
		}),
	],
})
```

## Adapters

Adapters run at build time. Pass one to `solas({ adapter })`; it configures the build output for a platform.

### Cloudflare

Solas ships a Cloudflare adapter that runs the RSC server as a Worker and serves prerender artifacts and client assets through the Cloudflare assets binding.

It targets the **Cloudflare Vite plugin beta** and the **`cf` CLI** workflow, where the Worker is configured by `cloudflare.config.ts`. Install the beta plugin (and `cf` for deploys):

```sh
npm install -D @cloudflare/vite-plugin@^2.0.0-rc.0 cf@^1.0.0-rc.5
```

```ts
// vite.config.ts
import { defineConfig } from 'vite'

import solas from '@jk2908/solas'
import cloudflare from '@jk2908/solas/adapters/cloudflare'
import react from '@vitejs/plugin-react'

export default defineConfig({
	plugins: [solas({ prerender: 'full', adapter: cloudflare() }), react()],
})
```

Give the Worker a name and a compatibility date that enables `nodejs_compat`:

```ts
// cloudflare.config.ts
import { defineConfig, defineWorker } from 'cf/config'

export default defineConfig({
	worker: defineWorker({
		name: 'my-solas-app',
		compatibilityDate: '2026-10-02',
		compatibilityFlags: ['nodejs_compat'],
	}),
})
```

> `cloudflare.config.ts` is an open beta and requires Node 22.18+. The Cloudflare build and deploy commands run under Node, not Bun. See the [`cf` documentation](https://developers.cloudflare.com/cf/).

#### Bindings

Bindings are declared in `cloudflare.config.ts` and read with the standard Cloudflare global. The adapter does not manage them:

```ts
// cloudflare.config.ts
export default defineConfig({
	worker: defineWorker({
		name: 'my-solas-app',
		compatibilityDate: '2026-10-02',
		compatibilityFlags: ['nodejs_compat'],
		env: {
			MY_KV: bindings.kv({ id: '...' }),
		},
	}),
})
```

```tsx
// server component
import { env } from 'cloudflare:workers'

const value = await env.MY_KV.get('key')
```

The Cloudflare Vite plugin emulates bindings in `cf dev` and `vite preview`, so there is nothing extra to configure locally.

Bindings are unavailable during the build-time prerender; reading one warns and returns `undefined`, so read it at request time or guard it with a fallback.

For types, the plugin writes `.cloudflare/types/index.d.ts` (bindings inferred from `cloudflare.config.ts`). Include it in `tsconfig.json` so `cloudflare:workers`'s `env` is typed:

```jsonc
{
	"include": ["app", ".solas/*", ".cloudflare/types"],
}
```

`cloudflare()` forwards its `cloudflare` option to `@cloudflare/vite-plugin`.

### Static

The static adapter forces `prerender: 'full'` so every route is rendered to HTML at build time, then assembles a directory any static host can serve. There is no server. The adapter mode overrides route-level PPR or SSR choices, so dynamic content is resolved during the build.

```ts
// vite.config.ts
import { defineConfig } from 'vite'

import solas from '@jk2908/solas'
import staticAdapter from '@jk2908/solas/adapters/static'
import react from '@vitejs/plugin-react'

export default defineConfig({
	plugins: [solas({ adapter: staticAdapter() }), react()],
})
```

`vite build` writes the site to `build/` (override with `outDir`): the client assets, each route as `<route>.html` (or `<route>/index.html` under `trailingSlash: 'always'`), its RSC payload as `<route>.rsc.txt`, the prerendered `401.html`, `403.html`, `404.html`, and `500.html` error documents for static hosting, plus `sitemap.xml` and `robots.txt`. Configure the host to use `404.html` for unmatched paths. Serve that directory with any static host.

Client-side navigation works with no server: the browser router fetches each route's `<route>.rsc.txt` payload instead of asking a server for `text/x-component`.

Because it forces full prerendering, routes that need a server are not a fit: per-route PPR or SSR opt-ins and dynamic routes without `params()`.

Server actions and runtime endpoints also need a server, so the build warns when the graph contains any (a `'use server'` module or a `+endpoint` file).

### Vercel

The Vercel adapter writes a Build Output containing static client files and a Node function that runs the Solas handler.

```ts
// vite.config.ts
import { defineConfig } from 'vite'

import solas from '@jk2908/solas'
import vercelAdapter from '@jk2908/solas/adapters/vercel'
import react from '@vitejs/plugin-react'

export default defineConfig({
	plugins: [solas({ adapter: vercelAdapter() }), react()],
})
```

```sh
vite build
vercel deploy --prebuilt
```

The adapter writes `.vercel/output` with:

- client assets in `static/`
- prerendered pages, RSC payloads, and PPR artifacts inside the function
- a function entry using `@jk2908/solas/runtime/node`
- a filesystem-first route followed by the Solas function

Options: `outDir` (defaults to `.vercel/output`), `runtime` (defaults to `nodejs22.x`), and `maxDuration`.

## Runtime helpers

Runtime helpers run at request time. They live under `@jk2908/solas/runtime/*` and are never passed to `solas({ adapter })`.

### Node

`vite dev` and `vite preview` already run the built handler in Node, so nothing extra is needed locally. For a production Node server, use `@jk2908/solas/runtime/node`:

```ts
// server.ts
import { serve } from '@jk2908/solas/runtime/node'

await serve()
```

```json
{
	"scripts": {
		"build": "vite build",
		"start": "NODE_ENV=production node server.ts"
	}
}
```

Set `NODE_ENV=production` before starting, or the server renders development payloads.

`serve()` loads the built RSC entry (`dist/rsc/index.js` by default). Options: `port` (defaults to `PORT` or `3000`), `host`, `outDir`, and `entry`. Run from the project root so the handler can resolve `dist`.

Set `precompress: true` in the Solas config to emit brotli variants of client and prerendered assets at build time. `serve()` negotiates them when the client sends `accept-encoding: br` and falls back to the original file otherwise. Dynamic HTML and RSC responses are streamed per request and are not precompressed, so compress those at a proxy or CDN if you need it.

For TLS, mount the handler on your own `https` server:

```ts
import { createServer } from 'node:https'

import { createHttpRequestListener } from '@jk2908/solas/runtime/node'

import handler from './dist/rsc/index.js'

createServer({ key, cert }, createHttpRequestListener(handler)).listen(443)
```

For HTTP/2, use `createHttp2RequestListener` with the compatibility API. Browsers only negotiate HTTP/2 over TLS, and `allowHTTP1` keeps clients that do not speak it working:

```ts
import http2 from 'node:http2'

import { createHttp2RequestListener } from '@jk2908/solas/runtime/node'

import handler from './dist/rsc/index.js'

http2
	.createSecureServer(
		{ key, cert, allowHTTP1: true },
		createHttp2RequestListener(handler),
	)
	.listen(443)
```

`serve()` is HTTP/1.1; use these listeners when Node terminates TLS or HTTP/2 itself.

Bun and Deno can call the handler directly:

```ts
// Bun
import handler from './dist/rsc/index.js'

Bun.serve({ fetch: request => handler.fetch(request) })
```

```ts
// Deno
import handler from './dist/rsc/index.js'

Deno.serve(request => handler.fetch(request))
```

### Cloudflare runtime

Workers have no filesystem, so they read Solas's output through the `ASSETS` binding. `createWorker` composes the Worker entry, and `createCloudflareAssets` builds the store:

```ts
import { createCloudflareAssets } from '@jk2908/solas/runtime/cloudflare'

const assets = createCloudflareAssets(env)
```

## Scripts

Add scripts to your app:

```json
{
	"scripts": {
		"dev": "vite dev",
		"build": "vite build",
		"preview": "vite preview"
	}
}
```

If you run Vite through Bun, use the Bun-backed commands instead:

```json
{
	"scripts": {
		"dev": "bunx --bun vite dev",
		"build": "bunx --bun vite build",
		"preview": "bunx --bun vite preview"
	}
}
```

## Commands

- `vite dev` starts the development server.
- `vite build` creates a production build. Solas finalizes that build by prerendering configured routes, writing the runtime manifest, generating `sitemap.xml` when enabled, and precompressing output when enabled.
- `vite preview` serves the built app for local verification.

## Security

### API endpoints

`+endpoint` handlers receive a `Request` and return a `Response`. Thrown errors from endpoint handlers return JSON as `{ error: { status, message } }` instead of rendering a page, and do not expose internal error details. Redirects thrown by `redirect()` return HTTP redirects.

Use `onEndpointError` to observe or replace these error responses.

A known path with the wrong method returns `405` with an `Allow` header. An `OPTIONS` request to a known path returns `204` with the same `Allow` header unless the app defines an `OPTIONS` handler.

Endpoint bodies and requests use the `security` defaults unless disabled.

Use `ok` to build a response with an inferred content type:

```ts
import { ok } from '@jk2908/solas/server'

export function GET() {
	return ok({ posts: [] })
}
```

`ok` returns `text/plain` for strings, JSON for objects, arrays, numbers, and booleans, and `204` for `null` or `undefined`. An explicit `content-type` in `init.headers` wins. Statuses are fixed at `200`, or `204` for `null` and `undefined`; use `Response` for custom statuses. Serialisation failures throw a Solas error with code `SOLAS_RESPONSE_SERIALISATION_FAILED`.

Use `fail(status, message)` to return a JSON error response:

```ts
import { fail } from '@jk2908/solas/server'

export function POST() {
	return fail(400, 'Invalid request')
}
```

### CSP

Generate a policy from `csp.directives`:

```ts
solas({
	csp: {
		directives: {
			'default-src': ["'self'"],
			'script-src': ["'self'"],
			'style-src': ["'self'"],
			'img-src': ["'self'", 'data:'],
			'object-src': ["'none'"],
			'base-uri': ["'self'"],
		},
	},
})
```

Keywords use CSP's single quotes, for example `"'self'"`, while scheme sources such as `data:` stay unquoted. Solas also accepts bare keywords such as `self` and `none`. Solas adds the policy to HTML responses:

- dynamic routes receive a per-request nonce
- full prerenders receive build-time hashes
- PPR receives both

The policy belongs to the document and remains active during client navigation. Inline scripts and styles must therefore be present in the initial document, or carry the document nonce.

Pass the request nonce to inline elements you render:

```tsx
import { nonce } from '@jk2908/solas/server'

const value = nonce()

return <style nonce={value}>{`body { margin: 0 }`}</style>
```

The accessor is synchronous, does not call `dynamic()`, and returns `undefined` during build/prerender. Static pages are hash-authorised instead. Use `(await headers()).get('x-nonce')` only when the component is already request-time and you want the header form. The same applies to inline `<script>` elements. Add `'unsafe-eval'` in development for React error stacks.

For fully hash-based pages, use `script-src 'self'` rather than `'strict-dynamic'`; browsers do not propagate hash trust to dynamic imports. Dynamic and PPR responses can use `'strict-dynamic'` because their bootstrap script has a nonce.

Use one source of policy. When `csp` is configured, it owns the generated HTML policy. A CSP supplied on the request takes precedence, and a CSP returned from a `headers` function is not used for HTML. If a proxy sets multiple policies, combine them before Solas receives the response.

With the static adapter, the policy is written as a `<meta http-equiv="Content-Security-Policy">` tag in each prerendered page. `frame-ancestors`, `report-uri`, and `sandbox` are ignored in meta; set those at the host level.

The build warns when a generated policy exceeds 8 KB because of inline style hashes.

Hashes cover inline `<script>` and `<style>` elements, not `style` attributes. Inline styles inserted during client navigation are not covered by the original document's hashes.

### CSRF

Solas protects server actions and `+endpoint` handlers against CSRF.

Server actions are always `POST` requests. `+endpoint` handlers are protected on browser-initiated `POST`, `PUT`, `PATCH`, and `DELETE` requests.

By default, browser requests must be same-origin.

When available, Solas checks browser provenance using:

- `Sec-Fetch-Site`
- `Origin`
- `Referer`

Solas also considers the effective request origin when your app is behind a proxy by using `X-Forwarded-Host` and `X-Forwarded-Proto`.

If you need to allow a trusted third-party browser POST source, configure it explicitly:

```ts
export default defineConfig({
	plugins: [
		solas({
			trustedOrigins: ['https://payments.example.com'],
		}),
	],
})
```

Requests from non-browser callers that do not send browser provenance headers are allowed by default, so typical server-to-server integrations and webhooks continue to work.

Cookie-backed app mutations should keep the default same-origin protection and only use `trustedOrigins` for narrowly scoped integrations that genuinely need cross-origin browser submissions.
