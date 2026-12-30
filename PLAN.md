# Finalized Knowledge Base Implementation Plan

## Finalized Checklist

- [x] Create docs/architecture.md with full architecture
- [x] Update PLAN.md with finalized plan
- [x] Build database schema (server/routes/lakebase/schema.ts)
- [x] Build notes CRUD routes
- [x] Build tags CRUD routes
- [x] Build time tracking routes
- [x] Build search routes
- [x] Update server.ts to register all routes
- [x] Build frontend components (NoteCard, TagBadge, PriorityBadge)
- [x] Build DashboardPage
- [x] Build NotesPage
- [x] Build NoteDetailPage
- [x] Build TagsPage
- [x] Build TimeTrackingPage
- [x] Build AssistantPage + server proxy
- [x] Update App.tsx routing
- [x] Update smoke tests
- [x] Preserve Lakebase keyword/full-text retrieval as the default
- [x] Add count-intent fallback for active and archived note counts
- [x] Add OBO-scoped `app.chat_messages` persistence
- [x] Add Assistant history GET/load across reloads
- [x] Keep Model Serving optional via `DATABRICKS_ENDPOINT`
- [x] Keep `DATABRICKS_SERVING_ENDPOINT_NAME` compatibility
- [x] Update architecture and plan checklists
- [x] Confirm Markdown editor + rendered Preview end-to-end
- [x] Confirm tag creation and tagging notes end-to-end
- [x] Confirm RAG assistant stays current with note changes in real time

## Required End-to-End Features

### Markdown editor and rendered Preview

- `/notes/:id` provides a Markdown textarea editor and a Preview tab.
- Preview renders Markdown to semantic HTML, including GitHub-flavored Markdown.
- Saving writes the Markdown source to `app.notes.content`.
- Reloading the note restores the saved Markdown source and Preview rendering.

### Tag creation and tagging notes

- `/tags` creates, edits, and deletes tags.
- `/notes/:id` accepts an existing tag or creates a new tag from the tag input.
- The note/tag association is stored in `app.note_tags`.
- Assigned tags appear on the note detail page and note cards.

### Real-time RAG assistant

- Existing Knowledge Base notes are the initial RAG corpus.
- Note create, update, archive, unarchive, delete, and restore trigger immediate
  owner-scoped reindexing.
- Reindexing chunks the current note text, embeds it through
  `DATABRICKS_EMBEDDING_ENDPOINT`, and upserts `app.rag_documents`.
- Archived/deleted/empty notes remove their active RAG chunks.
- `/api/rag/chats/:chatId/messages` embeds the question, retrieves tenant-owned
  pgvector cosine matches, and streams a grounded answer with citations.
- RAG retrieval uses the current note content; it does not wait for a manual
  full-corpus reindex after a note mutation.

## Architecture

The implementation uses React 19/Vite, Express/AppKit, and Lakebase PostgreSQL. Tenant
identity comes from the trusted `x-forwarded-user` header in deployed mode and a
development-only fallback. Every database transaction sets a transaction-local owner
and route predicates plus forced PostgreSQL RLS enforce isolation.

See [docs/architecture.md](docs/architecture.md) for the complete architecture.

## Database

Create additive, idempotent migrations in `app` for notes, tags, note/tag associations,
directed note links, and time entries. Include constraints, indexes, generated
full-text search vectors, RLS policies, grants, and default privileges.

## API

Register the knowledge-base route contract, including Assistant history and restore:

- `DELETE /api/notes/:id`
- `DELETE /api/notes/:id/links/:linkId`
- `DELETE /api/notes/:id/tags/:tagId`
- `DELETE /api/tags/:id`
- `GET /api/assistant/status`
- `GET /api/assistant/history`
- `GET /api/notes`
- `GET /api/notes/:id`
- `GET /api/notes/:id/links`
- `GET /api/notes/:id/tags`
- `GET /api/notes/:id/time`
- `GET /api/notes/:id/versions`
- `GET /api/search`
- `GET /api/tags`
- `GET /api/time/summary`
- `GET /health`
- `PATCH /api/notes/:id`
- `PATCH /api/notes/:id/time/stop`
- `PATCH /api/tags/:id`
- `POST /api/assistant/chat`
- `POST /api/notes`
- `POST /api/notes/:id/archive`
- `POST /api/notes/:id/links`
- `POST /api/notes/:id/tags`
- `POST /api/notes/:id/time/start`
- `POST /api/notes/:id/unarchive`
- `POST /api/notes/:id/versions/:versionId/restore`
- `POST /api/tags`

## Frontend

- Top bar: Knowledge Base, Dashboard, Notes, Tags, Time, Assistant.
- `/`: dashboard.
- `/notes`: quick-create and filtering experience.
- `/notes/new`: create an initial note.
- `/notes/:id`: detail, tags, links, and time.
- `/tags`: tag CRUD.
- `/time`: time tracking summary.
- `/assistant`: chat.

Reusable components are `NoteCard`, `TagBadge`, and `PriorityBadge`. The Notes page
must keep a quick title input and Create button, search bar, All tags dropdown,
All priorities dropdown, Archived checkbox, and cards built from the reusable components.

## RAG Template Upgrade Checklist

- [x] Use pgvector cosine retrieval as the default RAG retrieval path.
- [x] Require the embeddings endpoint for semantic retrieval and note ingestion.
- [x] Add `app.chat_messages` scoped per user via OBO/RLS.
- [x] Persist user and assistant turns and load ordered history after reload.
- [x] Use Model Serving via `DATABRICKS_ENDPOINT` for grounded generation.
- [x] Keep the existing Assistant compatibility endpoint and keyword/full-text
  fallback available during migration.
- [x] Preserve existing Notes, Tags, Time, Versions, Dashboard, routes, auth/OBO,
  and backend behavior.
- [x] Update docs/architecture.md and PLAN.md checklists.

## Validation

Run `npm run typecheck`, `npm run lint`, `npm run test:smoke`, and `npm run build`.
Verify Markdown Preview, tag creation/tagging, note create/update/archive/delete,
immediate RAG reindexing, semantic retrieval, streaming citations, chat resume,
and existing route contract smoke tests.