# 06 - Security, Operations, and Deployment

## Objective

Make RAG chat secure, observable, deployable, and reversible with existing AppKit and Databricks App configuration.

## Security

- Continue deployed identity from trusted `x-forwarded-user`.
- Development fallback remains development-only.
- Production fails closed when identity is missing.
- Never accept user IDs or owner values from request bodies.
- Set `app.user_id` in one transaction before RAG/chat queries.
- Apply explicit owner predicates and forced RLS.
- Keep raw embeddings, prompts, source chunks, and chat content out of browser payloads.
- Apply request limits to messages, source documents, chunk size, and top-k.
- Sanitize prompt content before logging.
- Remove secrets/provider details from errors.
- Keep source links and note IDs validated.

## AppKit and Serving

- Use AppKit Lakebase plugin for PostgreSQL.
- Use AppKit serving plugin and OBO identity for embeddings/generation.
- Register routes only after migrations/setup succeed.
- Preserve `DATABRICKS_ENDPOINT` preferred chat endpoint.
- Keep `DATABRICKS_SERVING_ENDPOINT_NAME` compatibility only after checking current behavior.
- Resolve endpoint aliases centrally.
- Do not use a global service identity for tenant RAG.

## Observability

Record:

- retrieval latency;
- embedding latency;
- serving latency;
- source count;
- token/response length;
- stream completion/disconnect;
- ingestion created/updated/deleted/failed.

Use stable operation names and trace IDs across retrieval, serving, streaming, persistence, and ingestion. Log no prompt text or source chunk content by default. Preserve existing `/health`.

## Deployment

- Update `databricks.yml`, `app.yaml`, and bundle resource bindings as needed.
- Decide create vs reuse for Lakebase instance/database during execution.
- Document workspace/profile, Lakebase resource, database, chat endpoint, embeddings endpoint, and bundle variables.
- Run migrations before route registration.
- Run initial note ingestion before generation verification.
- Use environment/bundle variables for external resources.
- Never embed workspace hosts, tokens, endpoint IDs, or database credentials in source.
- Add feature flags for streaming UI and generation only if rollback requires them.

## Rollback

- Migrations are additive and do not remove Knowledge Base tables.
- Existing keyword/full-text retrieval remains available.
- Existing compatibility Assistant endpoint remains available.
- Streaming UI can remain behind a flag until validation passes.
- Rollback generation endpoint: retrieval-only degraded mode.
- Rollback ingestion: keep existing full-text search.
- Database rollback must restore prior schema compatibility without deleting current data.

## Deployment Verification

After Databricks App deployment:

- `/health` is healthy.
- deployed identity resolves.
- migrations are current.
- ingestion count matches eligible notes.
- semantic retrieval returns owner-owned notes.
- generation streams.
- sources link to valid notes.
- chat resume/delete works.
- cross-user isolation fails.
- logs contain operational data without prompt/source text.

## Acceptance Criteria

- Production requests fail closed without identity.
- No cross-owner RAG/chat data is reachable.
- Logs contain no sensitive prompt/source content.
- Deployment configuration contains no secrets.
- Deployed app starts and returns healthy status.

