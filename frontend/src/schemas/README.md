# Compose schema snapshot

`compose-spec.json` is an unmodified Apache-2.0 snapshot of compose-spec at the immutable revision in `compose-spec.version.json`. Its SHA-256 is verified by the schema test. The upstream license is retained alongside it.

The production editor and preview pass this schema object to the real YAML worker with `enableSchemaRequest: false`. No runtime GitHub/schema-store dependency and no CSP exception are needed. Schema `$ref`s must remain internal. The schema is only imported by the lazy Compose editor.

To update, explicitly choose a reviewed upstream commit (never download `main`/`master` during build), fetch its schema and license, update revision/hash, inspect schema changes and external references, then run schema tests and actual worker/browser offline validation. YAML syntax and JSON Schema are not the entire Compose execution contract: interpolation, merged files, service image/build requirements and environment-dependent checks still use existing Compose validation before save/deploy. Do not falsely label schema-only success as deployable.
