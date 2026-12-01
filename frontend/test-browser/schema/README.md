# Real Compose YAML worker acceptance

This entry imports the same worker and local schema as the application. It is a test page, not a production route. It exposes no host or service operations.

From the repository root:

```sh
npm exec --workspace frontend -- vite build --config test-browser/schema/vite.config.js
npm exec --workspace frontend -- vite preview --config test-browser/schema/vite.config.js
```

Open `http://127.0.0.1:18938` in a real browser. For development mode, run `npm exec --workspace frontend -- vite --config test-browser/schema/vite.config.js` and open port 18937. Both apply a same-origin CSP; no remote schema exception is allowed.

The test-only `window.schemaAcceptance` exposes `set(text)`, `markers()`, `format()` and `value()`. Verify invalid YAML, an unknown service field, a long-form device missing `source`, a valid service, then disable network and repeat invalid/valid validation and formatting. Wait for diagnostics to finish, require zero external requests and zero console errors. Restore network in a finally block before other browser work. The test hook is never imported by the application.

The actual 2026-12-01 development and production-build browser runs both passed six cases with zero external requests and zero console errors. Private screenshots and detailed markers are cataloged in the production polish report. Schema-only checks do not replace `docker compose config` before file save or deployment.
