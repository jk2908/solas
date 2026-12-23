# Changelog

## 0.30.0

### Features

- Endpoint failures now return JSON `{ error: { status, message } }` responses without exposing unexpected error details. Redirects thrown from endpoints return HTTP redirects.
- Added `onEndpointError` to observe or replace endpoint failure responses.
- Added `405` responses with an `Allow` header for known paths called with the wrong method, and automatic `204` responses for `OPTIONS` requests to known paths.
- Added `security` defaults for server runtimes: common security response headers, HSTS on HTTPS production responses, a 1 MiB request body limit, and a 30 second request timeout. Configure or disable them with `security`, or use `UNSAFE_DEFAULTS` from `@jk2908/solas/security`.
- Added `ok()` and `fail()` response helpers from `@jk2908/solas/server`. Response serialisation failures throw the `SOLAS_RESPONSE_SERIALISATION_FAILED` error code.
- Endpoint requests skip multipart action detection, and long request timeouts share a scheduler instead of creating one timer per request.

## 0.29.4

### Features

- Added a generated client route-mode map so prefetches that the selected cache mode cannot retain are skipped.
- Added `router.cache.routeMap` to disable, filter, or bound the map. It is omitted when caching is off and defaults to a 1000-route cap.

## 0.29.3

### Fixes

- Request-time errors render dynamically instead of inheriting a matched route's `full` or `ppr` mode, so error responses receive a consistent CSP nonce.
- Full prerender artifacts are not served when middleware marks the request as failed.

## 0.29.2

### Fixes

- The shared LRU cache exposes native Map iterators instead of generator wrappers.

## 0.29.1

### Fixes

- Added a shared bounded `LruCache` for segment IDs, page artifacts, and layout cache storage.

## 0.29.0

### Breaking

- RSC segment IDs are now opaque build hashes instead of source file paths. Client router state, layout cache keys, page markers, and patch staging use the same IDs. Rebuild all prerender artifacts after upgrading.

## 0.28.5

### Fixes

- Consolidated public error types under `Solas.ErrorCode` and `Solas.ErrorOptions`.

## 0.28.4

### Fixes

- Renamed the internal error message and prerender header helpers for clarity.

## 0.28.3

### Fixes

- Simplified the internal prerender error request headers and shared error status messages.

## 0.28.2

### Fixes

- Runtime error rendering now keeps using the nearest error boundary instead of intercepting with a global prerendered artifact. Static builds still emit the global error documents.

## 0.28.1

### Fixes

- Reused `HttpException.StatusCode` for prerender error artifacts and renamed the internal prerender option to `errorStatus`.
- Documented the static-host RSC 404 fallback in the client router.

## 0.28.0

### Features

- Prerender 401, 403, 404, and 500 error documents during the build, including their RSC payloads. The static adapter emits `404.html` and status-specific error documents. Server runtimes continue to resolve the nearest error boundary at request time.
- Unknown client navigations on a static host now fall back to a full-document request when no RSC error payload is available.

### Fixes

- The static adapter applies CSP meta tags to prerendered error documents.

## 0.27.2

### Features

- Added a synchronous server `nonce()` accessor for request-time inline tags. It does not call `dynamic()` and returns `undefined` during build/prerender.

### Fixes

- Request-time HTML now adds the CSP nonce to the React bootstrap script directly instead of rewriting every inline script and style tag. Application-owned inline tags must receive the nonce from `nonce()`.

## 0.27.1

### Fixes

- Dynamic HTML responses now add the request CSP nonce to inline script and style tags, including React bootstrap scripts and framework-rendered styles.

## 0.27.0

### Breaking

- `redirect(url, status)` now takes options: `redirect(url, { status, type })`.

### Features

- PPR page patches now send only the request-time Suspense boundaries on client navigation. Static layout rows come from the build shell and static page rows come from `page.rsc`, so build-time values remain stable without shipping the full route again. Builds emit a required, versioned standalone `page.rsc` artifact, and the navigation shell excludes the static page rows, so the page is not shipped twice. Client navigation decodes the page directly without a client-slot wrapper and stages request-time patches against the page artifact's boundary paths. The page request starts alongside the patch, the current page stays mounted while it resolves, the next page is committed in a transition, and failed fetches are not cached. The page artifact is cached per path and cleared with router revalidation. Staged patches are filtered while the RSC response streams, and client boundaries resolve independently as their rows arrive.
- Added a Vercel adapter that writes a Build Output with static client assets and a Node function running the Solas runtime.
- `redirect()` now returns a real HTTP redirect when rendering has not started streaming, including RSC navigation. Server Actions navigate on the client when JavaScript is available, and form submissions use a `303` redirect.

### Fixes

- PPR page artifacts now load through the runtime asset store and replace Suspense slots with client-owned boundary markers, avoiding the client-slot lazy wrapper.
- Client navigation no longer remounts the shared layout when the redirect boundary resets for a new URL.
- Fully prerendered routes now emit an RSC payload alongside their HTML, so client navigations reuse the build-time content on every runtime instead of rendering the route again.
- Client navigations now accept RSC responses with error statuses, so custom 404 pages render instead of failing with an invalid payload error.
- Static responses now merge `Vary: Accept` with `Vary: Accept-Encoding` when precompression is enabled.
- The static adapter now forces full prerendering for routes that explicitly opt into `prerender: 'ppr'`, instead of silently omitting them from the output.

## 0.26.0

### Features

- Added manifest-driven `preloadClientChunks` links for each route's client entry and client chunks. Disable with `preloadClientChunks: false`.
- Dynamic HTML, RSC, and PPR responses from the Node runtime now negotiate brotli or gzip. This is separate from the build-time `precompress` option for static assets.

### Fixes

- Fixed prerendering of dynamic routes whose modules import CSS indirectly. The build-time scan environment now stubs CSS imports, so `staticParams` is read without triggering Vite's uninitialised CSS cache.

## 0.25.0

### Breaking

- `Solas` is now a types-only namespace. `Solas.Request` replaces top-level `SolasRequest`, `Solas.RequestMeta` replaces top-level `RequestMeta`, and `Solas.ErrorCode` exposes the error code type. `Solas.getVersion()` moved to a top-level `getVersion()` export.
- `SolasError` and `SolasErrorOptions` are no longer exported from the package root. The public error contract is the structural `Solas.Error` type plus `isSolasError`; the `SolasError` class remains internal.
- Removed the public browser and HTTP router error classes, including `ExternalUrlError`, `MissingRouteParamError`, and the `HttpRouterError` class. Use the structural `BrowserRouterError`, `RouteTargetError`, and `HttpRouterError` types with their `is*` guards, and branch on `code` for fields such as `param` and `endpointId`. `HttpException` and `Redirect` are unchanged.

## 0.24.0

### Breaking

- Router error codes now use `SCREAMING_SNAKE_CASE` with a `SOLAS_` prefix. For example, `external-url` is now `SOLAS_ROUTER_EXTERNAL_URL`, and `missing-param` is now `SOLAS_LINK_MISSING_PARAM`. Update any code that reads `error.code` from navigation events.

### Changed

- Reworked log and error messages. CLI output now uses aligned symbols and colour on a TTY, and messages no longer carry `[scope]:` prefixes.
- Added `createLogger(scope, options)` and use one module-scoped logger per subsystem. Per-file compression logs moved to debug with a summary at the end.
- Error messages and CLI lines no longer end with punctuation. Hints remain full sentences.
- Added a typed `ErrorCode` registry and exported `SolasError`, `ErrorCode` and `isSolasError` from the package root. `SolasError` now takes a code first, then the message and an optional hint.
- CLI timestamps are off by default. Server logs use ISO timestamps.

## 0.23.4

### Fixes

- Removed automatic indefinite caching of static PPR page patches. Page patches now always use the 30-second TTL, avoiding stale request data when conditional dynamic work is missed at build time.

## 0.23.3

### Breaking

- Replaced `router.cache.enabled` with `router.cache.mode`. Valid modes are `all`, `prerendered`, `full-only`, and `off`. The default is `prerendered` in production and `off` in development.

### Features

- PPR navigations now cache their static shell, so revisiting a route can commit instantly without a new shell request.
- In `all` mode, static PPR page patches are now cached indefinitely even when a parent layout is dynamic. Page patches with dynamic work still use the short TTL.
- Direct dynamic navigations are now cached for `router.cache.ttl` in `all` mode instead of always fetching again.

## 0.23.2

### Fixes

- Updated the Cloudflare adapter for the current `@cloudflare/vite-plugin` worker configuration shape.
- Updated the Cloudflare example and peer range to the RC toolchain.

## 0.23.1

### Fixes

- Build-time parser code no longer enters runtime worker bundles. This fixes Cloudflare dev startup failing while loading a WASM parser binding.

## 0.23.0

### Breaking

- `router.invalidate(path)` is now `router.evict(path)`. The method only evicts client cache entries and does not navigate or refresh.

### Features

- Optional catch-all routes (`[[...param]]`) now match both the parent path and its descendants.
- PPR routes now prefetch a static shell followed by a page/layout patch. Static layouts are cached independently and reused across navigations.
- Added `router.cache.maxLayoutEntries` to bound the number of cached layout nodes. Defaults to 100.
- Added `revalidatePath(path, scope)` for request-scoped path invalidation with literal and dynamic route patterns. Invalidation is shared across tabs through `BroadcastChannel`.
- Added a build guard for conditional `dynamic()` calls through local helpers in PPR layouts.

### Fixes

- PPR patch prefetches now return patch payloads instead of the shell artifact.
- PPR shell artifacts and parsed dynamic layout IDs are cached on the server.
- `revalidatePath` now throws outside a Server Action.
- Path invalidation now handles shared layouts, root paths, and concurrent requests correctly.
- The client layout cache is bounded and least-recently-used entries are evicted.

## 0.22.4

### Fixes

- Generated source no longer throws when a config value is explicitly `undefined`. Undefined object properties are omitted from generated config and manifest output.

## 0.22.3

### Fixes

- Generated RSC and Cloudflare entries now import the full runtime config instead of the browser-safe config. This restores config metadata such as titles and favicon links, along with CSP, headers, URL and other runtime options.
- A dynamic route whose static params cannot be evaluated during scanning now remains in the route graph and generated types instead of being silently dropped.

## 0.22.2

### Fixes

- PPR prefetches no longer enhance the route before returning `204`. Resolving the route UI cached lazy components that had never rendered, which could break the following RSC navigation with a server component error.
- Routes declared as PPR now use the effective prerender mode from the runtime manifest. A PPR route that produced a full artifact is prefetched and cached as a full route, while only routes with postponed work use the PPR path.

## 0.22.1

### Features

- Added `router.cache.enabled` to control the client route cache and prefetching. Caching is disabled during development by default and remains enabled in production. Set the option to override either environment.

### Fixes

- HMR cache invalidation now runs through the active router provider instead of a global cache callback.

## 0.22.0

### Features

- The client router cache retains fully prerendered route payloads for the lifetime of the document and evicts them by a byte budget. Dynamic prefetch payloads remain reusable until `router.cache.ttl` expires, which defaults to 60 seconds. Direct dynamic navigations stay fresh.
- `router.cache.maxBytes` and `router.cache.ttl` are configurable through the Solas plugin.
- `router.invalidate(path)` removes a cached route payload without navigating or refreshing the current page.
- Dynamic routes are prefetched in full, so a later navigation can reuse the prefetched payload. PPR routes still return `204` because shell prefetching is not implemented yet.
- Typed browser router, route target and HTTP router errors are exported from `@jk2908/solas/router` and `@jk2908/solas/server`.

### Fixes

- Navigations commit streamed RSC payloads as soon as the root is ready while the response continues in the background, so streaming routes are not blocked by byte accounting.
- Pending prefetches can stream directly into navigation instead of being dropped or fetched again.

### Changed

- `prefetch="auto"` now uses intent on devices without hover instead of viewport. Use `prefetch="viewport"` to opt into viewport prefetching explicitly.
- Dynamic prefetches remain reusable until their TTL expires instead of being consumed after one navigation.
- Client cache invalidation is explicit. Server actions no longer clear the router cache; HMR still clears it. Use `router.refresh()` for the current route or `router.invalidate(path)` for a specific path.

## 0.21.2

### Fixes

- Prefetch requests for PPR and dynamic routes now return a bodyless `204` response, avoiding an invalid response in runtimes that reject bodies for null-body statuses.

## 0.21.1

### Fixes

- `Announcer` no longer portals into `document.body`, fixing the hydration mismatch introduced in `0.21.0`.
- Announcer styles are imported by the component instead of a virtual entry stylesheet, so they ship only when the component is used.

### Changed

- `Announcer` is exported from `@jk2908/solas/router` and must be rendered once inside the root layout's `<body>`.

## 0.21.0

### Features

- Client-side navigation now resets focus to the document body and announces the new document title through a screen-reader-only assertive live region.
- Announcer styles are bundled into the client entry stylesheet, keeping the live region CSP-safe without inline styles.

## 0.20.0

### Breaking

- `createRuntimeHandler` now accepts a single options object instead of positional arguments. Generated Solas entries are updated; direct imports of `@jk2908/solas/env/rsc` must use the object form.

### Fixes

- Generated `.solas/solas.d.ts` now declares `virtual:solas-dev-client-css`, fixing TypeScript's `TS2307` when resolving the generated RSC entry.

## 0.19.3

### Fixes

- Prefetch responses are fully decoded into parsed route payloads, so their network requests finish even when no navigation follows.
- Automatic viewport prefetch now applies only to fully prerendered routes. PPR and dynamic routes return `204` and navigate normally until shell prefetch is implemented.
- Removed the redundant response cache; normal navigations remain streaming.

## 0.19.2

### Changed

- Viewport prefetch now waits for the page load and an idle period before starting. Hover and intent prefetch remain immediate.

## 0.19.1

### Fixes

- The Cloudflare development entry now receives the route client CSS map, so client component styles are linked in the initial HTML during dev.
- Development route CSS collection uses Vite's `transformRequest` instead of requiring a runnable RSC environment.

## 0.19.0

### Features

- Client component CSS is linked in the initial HTML per route, preventing a flash of unstyled content for prerendered, PPR and dynamic routes. Production builds derive the stylesheet plan from the RSC bundle graph; development derives it from Vite's module graph.
- Shared client-entry CSS is included on every route, while client-reference CSS is linked only for routes that use it.

### Changed

- The runtime manifest stores `clientCssByRoute`; there is no global client CSS union or runtime fallback.
- Development uses blocking `?direct` stylesheet links. Vite's HMR stylesheet may also appear, so the same CSS can be present twice in dev; production emits only the stylesheet link.
- The Cloudflare adapter resolves the RSC asset manifest from the RSC environment output directory.

## 0.18.0

### Breaking

- Route group directories are reserved syntax. A directory whose name is entirely wrapped in parentheses, such as `(marketing)`, no longer contributes a URL segment.
- Ambiguous routes now fail the build. This covers two pages at the same URL, two endpoints for the same method and URL, and routes such as `/blog/:id` and `/blog/:slug` that match the same URLs.

### Features

- Route groups: directories wrapped in parentheses group routes without adding a URL segment. Groups inherit layouts, loading states, status boundaries and middleware, and work for pages and endpoints. A group never creates a route by itself; `app/+layout.tsx` remains the app shell.
- Endpoints and middleware accept `.mts` and `.mjs` in addition to `.ts` and `.js`. CommonJS `.cts` and `.cjs` route modules remain unsupported.

### Fixes

- A missing `app/+layout.tsx` shell now fails the build instead of being logged and skipped.
- The route watcher and build guards recognise every supported route extension, so `.mts` and `.mjs` edits rebuild the graph and report unsupported adapter features.
- Duplicate layout-only segments are no longer emitted when a directory has multiple child directories.

### Changed

- Fatal route-graph errors use a shared `BuildError` type instead of matching error message prefixes.
- The Cloudflare adapter scans `.mts` and `.mjs` route files when pre-bundling request-time dependencies.

## 0.17.2

### Docs

- Clarified CSP guidance and removed unrelated package references.

## 0.17.1

### Fixes

- Links no longer prefetch the route currently displayed. The comparison uses pathname and search, so the same path with a different query still prefetches.

## 0.17.0

### Breaking

- Removed `prefetch="none"`. Use `prefetch={false}` or omit the prop.

### Features

- `Link` supports `prefetch="viewport"` and `prefetch="auto"`. Viewport prefetches on intersection; auto uses hover on hover-capable devices and viewport elsewhere.
- Viewport prefetching uses one shared `IntersectionObserver` per router root instead of one per link.
- `prefetch={false}` is now the explicit off value.

### Changed

- `Link` prefetch modes are resolved once into a single strategy before event handling.
- `Link` forwards refs with `useImperativeHandle` instead of merging callback refs manually.
- Examples use React 19.3.1.

## 0.16.3

### Fixes

- Server actions invoked from the browser now request the RSC representation (`accept: text/x-component`). The server previously answered with an HTML document, which surfaced as React's "Connection closed" error (#412) and left the UI un-updated even though the action ran.
- Static responses carry `Content-Length`, so prerendered HTML, CSS and client assets are no longer sent chunked.

### Changed

- The client hydrates inside `startTransition`, so the browser can paint the server markup before React walks the tree.
- Production builds pin `process.env.NODE_ENV` to the build mode and minify server bundles. This removes the development React branches and reduces the deployable output size.

## 0.16.2

### Changed

- The README covers setup and the public API only. Internal architecture notes, the Node security advisory aside, and redundant examples are removed.

## 0.16.1

### Fixes

- The build warns when `script-src` uses `'strict-dynamic'` and the build contains full prerendered routes. Their hashed bootstrap cannot load its dynamic import under `'strict-dynamic'`, so those routes need `'self'`, dynamic rendering, or PPR.

## 0.16.0

### Breaking

- Raised `engines.node` to `^22.23.4 || >=24.22.1`. Node 20 is end of life and does not receive the fix for CVE-2026-111497, a Brotli decoder flaw in Node that allows memory disclosure or code execution when a process decodes attacker-controlled Brotli data. Solas never decodes Brotli itself, but apps on `@jk2908/solas/runtime/node` should run a patched Node, particularly when they fetch responses an attacker can influence, since Node's `fetch` decodes `content-encoding: br` automatically.

### Features

- Middleware can pass a replacement request to `next(request)`, so it can add headers for downstream middleware and rendering.
- A structured `csp` config generates nonce and hash-based policies for dynamic, full, and PPR routes. CSP keywords can be written without their surrounding quotes. It cannot be combined with a `Content-Security-Policy` header in the `headers` config; a request CSP still takes precedence. The static adapter writes the generated policy as a meta tag in each prerendered page.
- Nonce-based CSP is supported for dynamically rendered HTML. Solas reads the nonce from the effective `Content-Security-Policy` set by middleware, an upstream proxy, or the `headers` config, applies it to the scripts it generates, and exposes it as `x-nonce` from `headers()`. Full routes do not receive nonces; PPR uses a nonce only for its resumed holes.
- Fully prerendered routes served by Solas receive build-time SHA-256 hashes for their inline scripts and styles. Solas appends the hashes to the effective CSP, so the HTML can stay cacheable without a nonce.
- PPR responses use hashes for the cached prelude and a request nonce for the resumed holes. Solas puts the nonce on the prelude bootstrap, so `strict-dynamic` and client-side nonce access keep working for the dynamic parts.
- Client navigations, prefetches, and server actions reuse the document nonce, so inline styles and scripts rendered after the initial load keep matching the document CSP. Hoistable `<style href precedence>` tags, including `@jk2908/cxx`, receive the nonce when the app passes it to the tag.

## 0.15.1

### Fixes

- The README separates build adapters from runtime helpers, so the Node runtime is no longer presented as an adapter.

## 0.15.0

### Features

- `@jk2908/solas/runtime/node` exports `createHttpRequestListener` for caller-owned `http` and `https` servers and `createHttp2RequestListener` for `http2` compatibility servers, with an exported `Http2RequestListener` type. HTTP/2 pseudo-headers are filtered out of the forwarded fetch `Request`, and `:authority` is used when there is no `host` header.

### Changed

- Internal asset-store and MIME helpers moved from `internal/runtimes` to `internal/assets.ts` and `internal/mime.ts`. The public `runtime/*` entries are unchanged.

## 0.14.0

### Breaking

- Runtime helpers moved out of `@jk2908/solas/adapters/*`: `serve` is now a named export from `@jk2908/solas/runtime/node`, and `createWorker`/`createCloudflareAssets` are now `@jk2908/solas/runtime/cloudflare`. The old `@jk2908/solas/adapters/node` and `@jk2908/solas/adapters/cloudflare/runtime` entries are removed. `@jk2908/solas/adapters/*` now contains build adapters only.

## 0.13.2

### Changed

- The Node adapter's response-stream loop and close handlers use declarations and `while (true)` for readability. No behaviour change.

## 0.13.1

### Fixes

- The Node adapter now aborts `request.signal` when the client disconnects, so streaming endpoints such as SSE can stop their producers.
- The Node adapter flushes response headers before streaming the body, so a delayed first chunk no longer leaves the client waiting with no response.
- The Node adapter cancels the response stream when the client disconnects, instead of continuing to write into a dead socket.

## 0.13.0

### Features

- Client navigation now scrolls to the top of a route on push, scrolls to a hash target when the URL has one, and restores the previous position on back and forward. `router.go(...)` and `Link` accept a `scroll` option (`'top'`, `'none'`, or `{ restore: y }`) to control this.

### Fixes

- Endpoint handlers with default or rest parameters now receive the request. Previously Solas passed it only when `Function.length` was non-zero.
- Request handling no longer resolves the base path and trailing slash twice per request: the dispatch layer passes its already-normalised path to the router.

### Changed

- The route finder caches import paths, and the dev watcher ignores `dist`, so large route graphs and long dev sessions do less repeated work.

## 0.12.0

### Features

- The static adapter supports client-side navigation. The build emits each fully prerendered route's RSC payload as `<route>.rsc.txt` next to its HTML, and the browser router fetches it, so a static host needs no server to answer navigations.
- The active adapter's name is exposed as `import.meta.env.SOLAS_ADAPTER`, so apps can branch on the platform.

## 0.11.1

### Fixes

- A document request is now served as HTML by default. Solas only returns the RSC payload when the client asks for `text/x-component` (and not `text/html`); a request to a page without that, such as `Accept: */*` or no `Accept` header, used to receive the RSC payload — and, for a page with no endpoint, an error.

## 0.11.0

### Breaking

- A route's static-params export is now `staticParams` (was `params`), matching the `Route.StaticParams` type. `Route.Prerender` became `Route.PrerenderMode` (`'full' | 'ppr'`); the `prerender` option and route export are typed `Route.PrerenderMode | false` (`false` turns prerendering off).

### Features

- Added build guards, installed by the adapters. An adapter declares the build features it supports (`actions`, `endpoints`) and Solas warns when the graph uses one it does not. The static adapter supports none, so it warns about server actions and `+endpoint` routes.

### Fixes

- The build-time prerender now shims `cloudflare:workers`, so an app that imports bindings at module scope no longer breaks the build. Bindings do not exist at build time, so reading one warns and returns `undefined`.

## 0.10.0

### Breaking

- Adapters moved under `@jk2908/solas/adapters/*` and are now default exports: `import cloudflare from '@jk2908/solas/adapters/cloudflare'`, `import serve from '@jk2908/solas/adapters/node'`, `import staticAdapter from '@jk2908/solas/adapters/static'`. The Cloudflare runtime (`createWorker`, `createCloudflareAssets`) is now `@jk2908/solas/adapters/cloudflare/runtime`. The old `/cloudflare`, `/cloudflare/vite`, and `/node` entries are removed.

### Features

- Added a static site adapter, `@jk2908/solas/adapters/static`. It sets `prerender: 'full'` and merges the client assets, full prerenders, `sitemap.xml`, and `robots.txt` into one directory any static host can serve.

## 0.9.1

- Trimmed the install section of the README.

## 0.9.0

### Features

- Added a `headers` config option to add response headers to every response Solas serves, for security headers (CSP, HSTS, and so on). Pass an object, or a function for per-request values.
- Solas now writes a `<link rel="canonical">` into each document's head, built from the resolved `url` origin and the request path. A route can override it by declaring its own canonical link in `metadata`.
- When `sitemap` is enabled, Solas also generates a `robots.txt` pointing at the sitemap, unless the app ships its own.

### Fixes

- Middleware now runs for fully prerendered routes. The prerender shortcut used to run before routing, so `+middleware.ts` was skipped on static routes.
- `url` and `VITE_APP_URL` are validated with the rest of the config (collected with the other errors) instead of throwing on invalid values.
- Generated `maps.ts` now separates its static imports from its dynamic exports with a blank line.
- The generated `sitemap.xml` and `robots.txt` are now served by the Node server as well as Cloudflare (the Node server returned 404 for them before).

## 0.8.3

### Changed

- `url` and `trustedOrigins` now accept plain strings, so `process.env` values can be passed directly without a cast. The resolved `url` is validated (it must be an `http(s)` origin) and normalised to its origin.

## 0.8.2

### Fixes

- The Cloudflare adapter copies `dist/sitemap.xml` to the asset root, so `/sitemap.xml` is served. It was generated at the output root but never copied into the deployed assets.

## 0.8.1

### Fixes

- The Cloudflare adapter no longer copies precompressed `.br`/`.gz` assets into the Worker's asset output. The assets binding served the Worker the compressed body, which Cloudflare then compressed again at the edge, so a hard load of a prerendered route rendered as garbled binary (a double-encoded or header-mismatched response). The Worker now serves the uncompressed asset and the edge handles encoding.

## 0.8.0

### Features

- Added a platform `adapter` option to `solas()`. `solas({ adapter: cloudflare() })` registers the adapter's plugins alongside Solas's own instead of spreading them into the Vite plugins array.
- Added a Cloudflare adapter for the Cloudflare Vite plugin beta and the `cf` CLI (`cloudflare.config.ts`). `@jk2908/solas/cloudflare/vite` exports `cloudflare()`, and `@jk2908/solas/cloudflare` exports `createWorker()` and `createCloudflareAssets()`.
- Fully prerendered routes are now written to `dist/static` at their route paths. The Cloudflare adapter copies them under `/_solas-artifacts` so the Worker serves them.
- Added `@jk2908/solas/node`, a `serve()` helper that runs the built handler on a Node or Bun HTTP server.
- Request-time reads use an injected `Assets` store with logical `{ namespace, path }` references (`client`, `static`, `artifact`) instead of filesystem paths.

### Breaking

- Requires Vite 8 (Rolldown). The `vite` peer is now `^8.0.0`. Use Vite's `resolve.tsconfigPaths` instead of `vite-tsconfig-paths`, which breaks Rolldown's handling of the `file://` imports `@vitejs/plugin-rsc` emits.
- Removed the `Runtime` facade (`Runtime.set`/`Runtime.reset`) and the `Runtime` export from `@jk2908/solas/env/rsc`.
- `createHandler` now takes an options object as its fourth argument: `createHandler(config, manifest, importMap, { assets, runtimeManifest })`.

### Fixes

- Route modules are now executed in a standalone Vite environment resolved for `serve`, instead of a second Vite server that reloaded the config and cloned the plugin graph.
- The Cloudflare adapter pre-bundles the Worker environments so workerd never re-optimises dependencies mid-request, which previously split React across two instances in `vite dev`.
- The Cloudflare adapter sets `htmlHandling: none` and stores prerenders under `/_solas-artifacts`, so the asset layer no longer serves a prerendered document at its route path. Previously an RSC navigation (`Accept: text/x-component`) to a fully-prerendered route received HTML and failed to parse ("Connection closed").

## 0.7.0

### Breaking

- Removed the `runtime` config option and the Bun/Node runtime adapters. Solas now uses the Node standard library directly, which Bun runs natively, so there is no runtime selection to configure. Generated entries no longer call `createRuntime`.

## 0.6.0

### Breaking

- Removed the `Solas` runtime namespace exports (`Solas.Config`, `Solas.Runtime`, `Solas.Events`) from the `@jk2908/solas` entry. Runtime constants now live in dedicated internal modules, and generated code no longer reaches through the namespace.
- Removed the `@jk2908/solas/$` export path. Generated environment entries now import directly from `@jk2908/solas/env/rsc`.
- Removed the `port` config option from `solas()`. The development port now comes from Vite's `server.port`. `url` remains available as an optional public origin and now resolves from the `url` option → `VITE_APP_URL` → the Vite dev server `host`/`port`.

### Features

- Generated `.solas` files are formatted with oxfmt before writing, and stale generated files are pruned when the codegen stops emitting them.
- Added a Vitest test suite covering unit, integration, and browser (React Testing Library) tests.

### Fixes

- Generated `entry.rsc.tsx` now emits valid code (`loadManifest` from `env/rsc`) instead of referencing an undefined `Config` import.
- Fixed the release pipeline by committing the postbuild measurement script.

### Changed

- Pinned `@vitejs/plugin-rsc` to `0.5.34`.
- Removed the Playwright e2e suite, fixtures, and scripts for now; unit, integration, and browser tests run through Vitest.
- Declared `engines.node` (`^20.19.0 || >=22.12.0`).

## 0.5.4 - 2026-06-08

- Add a BrowserRouterHistory API to sync app back/forward navigation with browser navigation.
- Expose BrowserRouterContext.history for gated use in client components

## 0.5.3 - 2026-06-06

- Ensured `createRuntime(...)` is exported from `@jk2908/solas/env/rsc` for generated RSC entry compatibility.
- Clarified hotfix packaging so generated environment code can always import `createRuntime` from the public `env/rsc` export path.

## 0.5.2 - 2026-06-06

- Fixed browser bundling regressions caused by exposing runtime creation through `Solas.Runtime.create(...)` in the shared `$` export path.
- Removed `Solas.Runtime.create(...)` and moved runtime selection to a server-only `createRuntime(...)` helper under internal runtimes.
- Updated plugin/runtime entry generation to call `createRuntime(...)` from `env/rsc`, keeping browser-reachable modules free of Node runtime imports.

## 0.5.1 - 2026-06-06

- Fixed production app bundling by removing the `mime-types` package dependency from Solas runtime paths, preventing client bundles from resolving `/node_modules/mime-types/*` imports.
- Added an internal `getMimeTypeFromPath(...)` helper for Node runtime MIME resolution with a safe `application/octet-stream` fallback for unknown extensions.
- Removed obsolete `src/adapters/*` runtime adapter files so runtime selection now consistently uses the internal runtime implementations.

## 0.5.0 - 2026-06-06

- Added runtime selection via `runtime: 'auto' | 'node' | 'bun'`, with `auto` choosing Bun when available and falling back to Node otherwise.
- Removed the default Bun runtime requirement from the documented workflow. Standard `vite dev`, `vite build`, and `vite preview` commands now work on the default Node path, while Bun-backed Vite commands remain available when you want to run Solas in Bun.
- Added a dedicated `@jk2908/solas/$` runtime-safe export for generated/runtime code so preview and production server bundles no longer need to pull through the package root plugin entry.
- Fixed prerender static param resolution to stop depending on host support for `Promise.try`, so build-time route processing now works correctly under Node-based Vite runs.

## 0.4.5 - 2026-05-29

- Documented concrete `href` and `router.go(...)` usage in the README, including how explicit `query` values merge with an existing query string and take precedence for duplicate keys.
- Clarified in the README that `router.go(...)` and `router.refresh()` are awaitable, and that `router.refresh()` always refreshes the current browser location at call time.
- Fixed browser-router typing so `refresh` is exposed as a promise-returning method, matching the runtime implementation.

## 0.4.4 - 2026-05-29

- Added `router.refresh()` to the browser router, and made it clear that it clears the current route cache before fetching a fresh RSC payload.
- Reworked browser-router response caching so prefetched RSC responses can be reused by later navigations without a second fetch.
- Documented client routing and generated route typing in the README, including `useRouter()`, `router.go()`, `router.prefetch()`, `router.refresh()`, `Link` prefetch behaviour, and typed `Route.Metadata`/`Route.StaticParams` usage.
- Added a refresh demo route to the basic example app for manual regression testing.

## 0.4.3 - 2026-05-27

- Updated README docs to show that `dynamic()` must be awaited in request-time deferred `ppr` usage examples.
- Clarified route docs for `+endpoint.ts`, including that endpoint files can be placed anywhere in `app/` and how GET requests are resolved when `+page.tsx` and `+endpoint.ts` share a route.
- Tightened README language around experimental status, `url`, and `trustedOrigins`/CSRF guidance.

## 0.4.2 - 2026-05-22

- Changed `precompress` to default to `false`, so Solas no longer emits precompressed build output unless you opt in.
- Narrowed precompression to browser-served client assets and full prerendered HTML, so enabling `precompress` no longer writes `.br` files for internal `.solas` support artifacts.

## 0.4.1 - 2026-05-22

- Fixed redirect recovery during prerender and production HTML rendering, so redirecting routes now resolve as redirects instead of failing as generic Server Components render errors.
- Fixed build-time route export detection to ignore commented-out exports and transpile-only syntax before reading literal values, so stale commented `prerender` exports no longer change prerender mode.

## 0.4.0 - 2026-05-11

- Added CSRF protection for server actions and `+endpoint` handlers, plus a new `trustedOrigins` config option for tightly scoped cross-origin browser submissions. The checks are proxy-aware and use browser request headers when available.
- Added Vite `base` support across server routing, prerendering, and browser navigation, so apps mounted under a subpath resolve routes and generated asset URLs correctly.
- Changed static file handling so copied `public` files are served from the application root, while framework-generated files now live under the reserved `/_solas/*` path.
- Breaking: removed the `solas` CLI compatibility layer and switched the documented app scripts to Bun-backed Vite commands (`bunx --bun vite dev`, `build`, and `preview`).
- Moved Solas post-build work into the Vite plugin lifecycle, so prerendering, runtime manifest emission, sitemap generation, and precompression now run after the full app build instead of through an outer CLI wrapper.
- Added `Solas.Runtime.Manifest` and `Solas.Runtime.loadManifest(...)` for runtime artifact and public-file lookups, while keeping artifact-specific manifest types and helpers under `Prerender.Artifact`. The runtime manifest now lives at `dist/.solas/runtime-manifest.json` instead of under `.solas/ppr`.
- Stopped serialising stack traces in `HttpExceptionLike`, so server-rendered error payloads no longer include stacks.

## 0.3.9 - 2026-05-07

- Split shared `BrowserRouter` navigation types and target-building helpers into a dedicated internal module, so generated environments and type-only imports no longer need to pull through the full browser router runtime.
- Made the `solas()` plugin config argument optional.

## 0.3.8 - 2026-04-30

- Improved route module type safety for params, metadata, and static params, and ensured HTTP error boundaries receive route params too.
- Moved initial route-graph generation to Vite's `buildStart()` hook for more reliable build setup.
- Exported `HttpExceptionLike` from the public navigation api for typing serialised HTTP-style errors.
- Improved tree-shaking by keeping HMR-only browser runtime code out of non-HMR builds.
- Switched build-time export loading to Vite's module loader, so route exports resolve through Vite transforms and aliasing during builds.
- Fixed `abort(...)` during rendering so surfaced HTTP exceptions again resolve through the nearest matching boundary instead of failing as generic production render errors. This fixes a regression introduced in `0.3.7` when the outer `Suspense` was removed, while keeping that `Suspense` removed.

## 0.3.7 - 2026-04-25

- Fixed shell rendering so routes without a root `+loading` fallback no longer wrap the entire document in `Suspense`, which removes misplaced `<!--html-->`, `<!--head-->`, and `<!--body-->` markers from streamed HTML.

## 0.3.6 - 2026-04-24

- Fixed broken client-side `<Link />` navigation in Vite dev by excluding Solas browser runtime entry points from `optimizeDeps`, so the browser entry and client-reference router modules share a single `BrowserRouterContext` instance.

## 0.3.5 - 2026-04-23

- Fixed client-side navigation to same-origin routes that later resolve to a 404 or error state by committing the target URL to browser history before the RSC payload finishes loading, so broken internal links no longer leave the route unchanged.

## 0.3.4 - 2026-04-23

- Fixed `hydrateRoot` missing named export error in the browser by removing the erroneous `optimizeDeps.exclude` for `react-dom/client`. Excluding it prevented Vite from pre-bundling the CommonJS wrapper, so the named export was never exposed to browser ESM consumers.

## 0.3.3 - 2026-04-23

- Fixed HTML missing-route rendering when Solas is installed from npm by serialising `HttpException` and `Error` values into transport-safe objects before they cross the RSC payload boundary, preserving the expected 404 flow instead of crashing during SSR.

## 0.3.2 - 2026-04-21

- Fixed PPR flight transport and closed-connection handling by replacing `rsc-html-stream` with the local runtime transport.
- Fixed prerender artifact manifest handling for dynamic params by writing the final built artifact manifest and using it for runtime artifact lookups.

## 0.3.1 - 2026-04-07

- Fixed `useSearchParams()` client builds.
- Reworked the code generators to keep the source templates readable while still emitting tidy generated files.
- Added a shared template dedent helper for generated source and tightened nested object and route map indentation.
- Made generated config output emit logger code only when a logger level is configured.

## 0.3.0 - 2026-04-07

- Fixed `useSearchParams()` hydration so query-driven ui uses the initial request url on first render.
- Switched internal runtime and generated imports to explicit `.js` specifiers, and corrected the router action import path.
- Simplified generated config, manifest, and route map output to emit source literals directly.
- Removed the generated-file formatting pass and deleted the internal `Format` helper.
- Documented that the Solas cli currently requires Bun 1.2+ on `PATH`.

## 0.2.3 - 2026-04-02

- Previous release.
