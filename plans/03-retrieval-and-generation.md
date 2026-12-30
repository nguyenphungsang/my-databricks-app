# 03 - Retrieval and Generation

## Objective

Implement tenant-owned pgvector cosine retrieval, bounded context assembly, grounded prompt construction, and Databricks Model Serving generation.

## Retrieval API

Add an internal RAG retrieval module that:

- validates question, top-k, minimum score, and optional source filters;
- embeds the question with `DATABRICKS_EMBEDDING_ENDPOINT`;
- sets `app.user_id` in a transaction;
- filters `app.rag_documents` by owner and optional source type;
- uses cosine distance `<=>` against a cast vector;
- sorts ascending by cosine distance;
- applies bounded `LIMIT`;
- returns title, URI, note ID, chunk ID, snippet, similarity score, source type, and metadata.

Default retrieval parameters:

- top-k: 5.
- cosine threshold/score policy: configurable and tested against representative notes.
- source filter: `knowledge_base_note`.
- active notes only, based on current note status.

The existing PostgreSQL keyword/full-text retrieval remains available as a compatibility/fallback path, but the full template target uses pgvector as the default for semantic questions.

## SQL Shape

- Set `app.user_id` with `set_config(..., true)` before retrieval.
- Explicitly predicate `rd.user_id = $1`.
- Join owner-aware note data for current status/title.
- Cast the question embedding to the configured vector dimension.
- Use `rd.embedding <=> CAST(:embedding AS vector)`.
- Sort by ascending distance.
- Bound top-k.
- Add optional title/full-text prefilters only if measured retrieval quality requires them.
- Never use a request-supplied owner.

## Context Assembly

- Deduplicate overlapping chunks.
- Prefer chunks with highest similarity.
- Apply a configurable maximum context token/character budget.
- Keep source title, note ID, URI, and chunk ID for citation mapping.
- Include only current active notes.
- If no vectors match, return no-context retrieval-only response.
- If retrieval fails, return a clear 503/502 error; do not silently fabricate sources.
- Make context assembly deterministic for identical retrieval results.

## Prompt

- System context contains retrieved chunks only.
- User message is the authenticated user's question.
- Instruct the model:
  - answer using supplied context;
  - cite note IDs/titles/URIs where used;
  - say when context is insufficient;
  - do not invent note data;
  - keep answer concise unless the question requires detail.
- Include current conversation history only after the retrieved context and within a bounded history budget.
- Keep system prompt and source mapping out of browser-visible internals.

## Serving Integration

- Chat endpoint: `DATABRICKS_ENDPOINT`; default `databricks-gpt-5-4-mini`.
- Use AppKit `asUser(req).serving(...)` for OBO generation.
- Preserve OpenAI-style chat payload compatibility and Databricks response shapes.
- Add a narrow adapter for streaming response shapes if AppKit does not expose a stream.
- Generation failure after retrieval returns a clear 502 with no provider details.
- The chat endpoint is required for the full template target. A retrieval-only response is permitted only as an explicit degraded/fallback mode, not the default.
- The existing Assistant `/api/assistant/chat` compatibility endpoint remains available.

## Response

For a retrieval-only degraded response:

- return answer text;
- source list;
- `mode: retrieval-only`;
- clear reason.

For generated responses:

- stream answer text;
- emit source metadata before tokens;
- emit completion metadata;
- include citation/source IDs.

## Acceptance Criteria

- Another owner's chunks cannot be returned.
- Semantic questions retrieve relevant existing notes.
- Context assembly is bounded/deterministic.
- Citations resolve to valid note IDs or external URIs.
- A generation failure does not leak provider details.
- Existing keyword/full-text fallback remains usable.

