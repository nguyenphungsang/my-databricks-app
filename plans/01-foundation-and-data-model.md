# 01 - Foundation and Data Model

## Objective

Prepare dependencies, configuration, database migrations, and server modules for pgvector retrieval, embeddings, chat sessions, and streamed history.

## Dependencies

- Add a streaming AI SDK compatible with Express, React, AppKit, and Databricks OpenAI-style serving responses.
- Add PostgreSQL vector support compatible with Lakebase.
- Confirm whether AppKit exposes the required serving invoke/stream behavior; if not, use a narrowly isolated Databricks SDK/HTTP adapter.
- Add test dependencies only where the existing Vitest setup does not already cover vector, stream, or HTTP behavior.
- Do not add pgvector or embeddings as optional runtime dependencies; they are required for the full template target.

## Configuration

- Preferred chat endpoint: `DATABRICKS_ENDPOINT`; default template value `databricks-gpt-5-4-mini`.
- Embeddings endpoint: `DATABRICKS_EMBEDDING_ENDPOINT`; default `databricks-gte-large-en`.
- Keep `DATABRICKS_SERVING_ENDPOINT_NAME` as a compatibility alias only after confirming it does not conflict with existing Assistant behavior.
- Add `DATABRICKS_CONFIG_PROFILE` and `DATABRICKS_HOST` support where AppKit/OBO configuration requires it.
- Define embedding dimension as 1024 for the default endpoint.
- Add a configurable dimension value, but require it to match the configured endpoint and database vector column.
- Validate endpoint names, dimension, and required profile/host values at startup.
- Do not embed workspace hosts, tokens, endpoint IDs, or credentials in source.

## Schema

Create additive, idempotent migrations in `app`.

### `app.rag_documents`

- `id` BIGINT identity primary key.
- `user_id` TEXT owner.
- `source_type` TEXT (`knowledge_base_note` or future external source).
- `source_note_id` BIGINT nullable, owner-aware FK to `app.notes`.
- `source_id` TEXT nullable external source identifier.
- `source_title` TEXT.
- `source_uri` TEXT nullable.
- `chunk_index` INTEGER.
- `chunk_text` TEXT.
- `embedding` vector(1024) or configured dimension.
- `content_hash` TEXT.
- `source_hash` TEXT.
- `metadata` JSONB.
- `created_at`, `updated_at`.
- Owner/source/chunk/content hash uniqueness.

### `app.chat_sessions`

- `id` UUID or BIGINT identity primary key.
- `user_id` TEXT owner.
- `title` TEXT.
- `created_at`, `updated_at`.
- Optional `last_message_at`.

### `app.chat_messages`

- `id` UUID or BIGINT identity primary key.
- `user_id` TEXT owner.
- `chat_session_id` owner-aware FK to `app.chat_sessions`.
- `role` (`user`/`assistant`/optional system).
- `content` TEXT.
- `sources` JSONB.
- `status` (`complete`/`incomplete`/`error`).
- `created_at`.
- Optional `completed_at`.

Do not reuse the existing `app.chat_messages` table for sessions unless its current schema is first proven compatible. The current table is ordered unscoped turns; the full template needs session ownership and source metadata. A migration must preserve existing rows and add/rename safely.

## Constraints and RLS

- Enable and force RLS on every new owner-owned table.
- Policies read transaction-local `app.user_id`.
- Deny access when `app.user_id` is unset.
- Explicit owner predicates remain in route SQL even with RLS.
- Owner-aware FKs use `(user_id, id)` composites.
- Add checks for source type, role, status, chunk index, non-empty chunk text, and valid source identity.
- Add indexes for owner/update, owner/source, session/time, and source note.
- Add a pgvector cosine index (HNSW preferred; IVFFlat fallback only after Lakebase capability check).
- Grant table/sequence privileges and default privileges through the existing migration pattern.
- Migration must be repeatable and preserve current Knowledge Base data.

## Server Modules

Create focused modules for:

- vector extension/schema setup;
- embedding invocation;
- chunking and note ingestion;
- vector retrieval;
- prompt/context assembly;
- chat generation/streaming;
- chat session/message persistence;
- source/citation mapping.

Keep existing knowledge-base route modules and `withUserTransaction` intact.

## Startup

- Initialize Lakebase schema/migrations before route registration.
- Verify pgvector extension/vector type before accepting RAG requests.
- Validate endpoint configuration before generation; retrieval may still start if embeddings are configured.
- Do not block normal startup on note ingestion.
- Keep `/health` behavior and unauthenticated availability.

## Acceptance Criteria

- Migrations repeat with no duplicate objects or data loss.
- Existing 26 Knowledge Base routes remain registered.
- New tables are inaccessible without `app.user_id`.
- Vector dimension matches the configured embedding endpoint.
- Existing `app.chat_messages` history is preserved or explicitly migrated.
- The app starts without a large ingestion job.

