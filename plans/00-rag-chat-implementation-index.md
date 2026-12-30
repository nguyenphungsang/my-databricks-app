# RAG Chat Implementation Plan Index

## Purpose

Upgrade the existing Knowledge Base application into a full streaming RAG Chat App backed by Lakebase PostgreSQL, pgvector, Databricks embeddings, and Databricks Model Serving. The existing Knowledge Base pages, routes, data, authentication, and OBO behavior remain available; RAG chat is added as a first-class experience.

## Sources

- `PLAN.md`: finalized current Knowledge Base behavior, route contract, auth/RLS, optional current Assistant, and validation expectations.
- `RAG_TEMPLATE.md`: full RAG Chat App template behavior, data flow, pgvector retrieval, embeddings, Model Serving generation, streaming, history, and scaffold/resource setup.
- `docs/architecture.md`: current runtime topology, tenant boundary, schema, route contract, Assistant behavior, and frontend.
- Existing `server/routes/knowledge-base/*`, `server/routes/lakebase/schema.ts`, `server/server.ts`, `client/src/pages/AssistantPage.tsx`, and `package.json`.

## Agreed Target

- Full template behavior: embeddings + pgvector cosine retrieval + streaming generation.
- Initial corpus: existing tenant-owned Knowledge Base notes.
- Serving endpoints: template defaults (`databricks-gpt-5-4-mini` chat; `databricks-gte-large-en` embeddings).
- Integration: preserve Knowledge Base pages/routes and add RAG chat alongside them.
- Deployment: include Databricks App deployment and deployed verification.
- Workspace/profile: unknown; decide during execution.
- Lakebase resource: create vs reuse unknown; decide during execution.
- Existing `plans/00`–`07`: replaced by this set.

## Required Outcome

The resulting application:

1. Keeps all existing Knowledge Base CRUD, search, tags, time, versions, dashboard, routes, auth/RLS, and OBO behavior.
2. Adds an additive `app.rag_documents` vector table and chat-session/message tables.
3. Ingests existing Knowledge Base notes into deterministic chunks and 1024-dimensional embeddings.
4. Uses tenant-owned pgvector cosine retrieval for semantic questions.
5. Uses AppKit OBO serving for embeddings and chat generation.
6. Streams grounded answers with source metadata and citations.
7. Persists resumable chat sessions/messages in Lakebase.
8. Keeps the existing Assistant fallback endpoint and current history behavior compatible during migration.
9. Adds a polished Assistant session/sidebar/chat UI while retaining existing navigation.
10. Runs migrations, ingestion, local validation, deployment, and deployed verification.

## Plan Files

1. [Foundation and Data Model](01-foundation-and-data-model.md)
2. [Ingestion and Note Reindexing](02-ingestion-and-seeding.md)
3. [Retrieval and Generation](03-retrieval-and-generation.md)
4. [Streaming and Chat History](04-chat-streaming-and-history.md)
5. [UI Experience](05-ui-experience.md)
6. [Security, Operations, and Deployment](06-security-observability-deployment.md)
7. [Validation and Rollout](07-validation-and-rollout.md)

## Execution Order

```text
foundation
  -> note ingestion/reindex
  -> vector retrieval
  -> grounded generation
  -> streaming/history
  -> UI
  -> security/operations/deployment
  -> validation/rollout
```

## Execution Gates

- Gate 1: migrations and RLS pass repeatedly.
- Gate 2: existing notes produce valid 1024-dimensional vectors.
- Gate 3: semantic retrieval returns only the authenticated owner's notes.
- Gate 4: generation is grounded and citations resolve.
- Gate 5: streaming/history survive reload/disconnect.
- Gate 6: existing Knowledge Base routes and `/health` remain passing.
- Gate 7: deployed app identity, health, retrieval, generation, and history pass.

## Open Execution Decisions

- Databricks CLI profile/workspace.
- Create a new Lakebase instance/database or reuse existing.
- Whether to use the existing app's current database or a separate RAG database.
- Exact production bundle/resource bindings after workspace resources are known.

