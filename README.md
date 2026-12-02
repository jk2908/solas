# Solas

Main framework documentation:

- [packages/solas/README.md](packages/solas/README.md)

## Development CSS note

In development, Solas emits a blocking `?direct` stylesheet link for client component CSS to avoid a flash of unstyled content. Vite also injects its HMR `<style>` for the same module, so the CSS appears twice in dev. This is expected and does not happen in production; this may be looked at in future.

## Prefetch note

Prefetching is opt-in through `Link` or `router.prefetch()`. `prerendered` mode prefetches full routes, PPR shells, and PPR page artifacts; `all` mode also prefetches PPR patches and dynamic payloads. Prefetches that the selected mode cannot retain are skipped.

`router.cache.routeMap` controls the generated route-mode map (`true`, `false`, or `{ max, filter }`). It is omitted when caching is off and defaults to a maximum of 1000 routes.
