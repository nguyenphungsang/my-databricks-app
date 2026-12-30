# 02 - Ingestion and Note Reindexing

## Objective

Turn existing tenant-owned Knowledge Base notes into deterministic chunks with valid embeddings stored in `app.rag_documents`.

## Source Selection

Initial source: existing Knowledge Base notes.

- Use note title and Markdown content.
- Include active/draft/published notes.
- Exclude archived notes by default.
- Preserve note ID and direct `/notes/:id` links.
- Preserve note title, priority, status, tags, outgoing links, and update time in metadata.
- Use `source_type = knowledge_base_note`.
- Use `source_note_id` for owner-aware note linkage.
- Keep external corpus support in the schema/configuration for future use, but do not require Wikipedia seed data.

The implementation must not silently replace tenant-owned notes with a global seed corpus.

## Chunking

- Split on paragraph boundaries first.
- Apply configured character/token limits with overlap.
- Normalize whitespace and Markdown where useful.
- Reject empty chunks.
- Preserve source note ID, title, chunk index, and section metadata.
- Make chunking deterministic.
- Define stable chunk identity from owner, source note ID, chunk index, and content hash.
- Avoid splitting code fences, tables, or headings where practical.
- A changed note should produce a new or updated chunk set without duplicate rows.

## Embedding Pipeline

- Invoke `DATABRICKS_EMBEDDING_ENDPOINT` through AppKit OBO serving.
- Default endpoint: `databricks-gte-large-en`.
- Default vector dimension: 1024.
- Batch within provider limits.
- Validate returned vector length exactly.
- Reject malformed/non-numeric vectors.
- Hash source content and chunk text.
- Re-embed only changed chunk content.
- Upsert by owner/source/chunk/content hash.
- Delete stale chunks only after successful replacement of changed content.
- Never write a chunk with an invalid vector or unset owner.

## Reconciliation

For each authenticated owner:

1. Read current eligible notes.
2. Build deterministic chunks and hashes.
3. Compare existing RAG rows.
4. Create/update changed chunks.
5. Delete stale chunks for changed/deleted/archived notes.
6. Return created, updated, deleted, skipped, failed counts.

Changed notes must be reindexed only when content/hash changes. Reindexing one note must not re-embed unrelated notes.

## Execution Modes

- Explicit setup/CLI command for initial ingestion.
- Guarded startup job only when explicitly enabled.
- Manual authenticated reindex endpoint or admin CLI.
- Optional note-change hook to reindex the changed note after save/archive.
- Do not block normal startup indefinitely on ingestion.
- A large initial ingestion must run asynchronously or via a bounded setup command.

## Error Handling

- Log source note ID and chunk index, never source text.
- Isolate embedding, database, and note-read failures.
- Return a per-source ingestion summary.
- Retry transient provider failures with bounded backoff.
- Fail a source atomically where practical; do not leave partial vector writes.
- A failed note must not prevent unrelated notes from continuing.

## Operational Behavior

- Ingestion runs with the authenticated owner's transaction-local `app.user_id`.
- Owner values come only from resolved identity.
- Reindexing a note owned by another user is denied.
- Archived notes are removed from retrieval after reindex.
- Existing full-text search remains available during vector ingestion.
- RAG retrieval should not become available for a note until its embedding write succeeds.

## Acceptance Criteria

- Identical note content produces stable chunk identities.
- Changed note content re-embeds only changed chunks.
- Archived/deleted notes have no active RAG chunks.
- Every stored chunk has owner, valid source, valid hash, and 1024-dimensional vector.
- Existing Knowledge Base routes remain usable during ingestion.
- Initial ingestion can be rerun safely.

