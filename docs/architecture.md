# Knowledge Base Architecture

## Overview

The application is a private multi-user Markdown knowledge base. It uses a React/Vite
browser application, an Express/AppKit server, and Lakebase PostgreSQL. The browser
never receives database credentials and all tenant data is scoped by the authenticated
Databricks/AppKit identity.

## Runtime Topology

```text
Browser
  -> React 19 + react-router
  -> /api/* HTTP
  -> Express/AppKit server
  -> Lakebase PostgreSQL pool
  -> Optional Foundation Model serving endpoint
```

The server plugin in `server/server.ts` initializes the database before route
registration. The Lakebase plugin supplies the app-level SQL pool. The browser uses
relative API URLs so the same app deployment serves both UI and API.

## Identity and Tenant Boundary

The trusted `x-forwarded-user` header is the deployed identity source. In
`NODE_ENV=development`, the server may use `LOCAL_DEV_USER_ID` or the documented
`local-dev` fallback. Production returns `401` and does not acquire a database
connection when no identity is available. The client must never supply `user_id`.

Every mutating and read transaction:

1. Acquires one pool connection.
2. Runs `BEGIN`.
3. Sets `app.user_id` with `set_config(..., true)`.
4. Executes route SQL with the owner in explicit predicates.
5. Commits or rolls back and releases the connection.

PostgreSQL row-level security is forced on every tenant-owned table. Policies read the
transaction-local `app.user_id` setting and deny access when it is unset.

## Database Schema

The application schema is in `app` and contains:

- `app.notes`: user-owned Markdown notes, priority, status, timestamps, generated
  PostgreSQL full-text vector.
- `app.tags`: user-owned display names, normalized names, optional colors.
- `app.note_tags`: owner-aware note/tag associations.
- `app.note_links`: owner-aware directed note-to-note links with no self-links.
- `app.time_entries`: owner-aware timer and manual time records.
- `app.note_versions`: owner-aware note snapshots with version numbers and restore metadata.
- `app.chat_messages`: owner-aware ordered Assistant conversation turns with JSONB
  source citations.

Migrations are additive and idempotent. They create indexes, constraints, RLS policies,
grants, and default privileges without dropping starter or user data.

## API Architecture

The server exposes exactly the finalized knowledge-base route contract. Routes are
implemented in focused modules:

- notes: CRUD, archive/unarchive, links, tags, versions, and note time
- tags: CRUD
- time: start/stop/list/summary
- search: full-text and metadata search
- assistant: status and chat proxy

Request validation uses Zod. Database failures are logged on the server and returned
as generic client-safe errors. IDs, pagination, sorts, filters, enums, and payloads
are allow-listed or validated before SQL construction.

## Search

Search uses PostgreSQL `tsvector` generated from note title and Markdown content.
The GIN index supports title/content full-text queries. Route filters add exact
priority, status, and tag predicates. Ranking combines text relevance with note
metadata and update recency.

## Time Tracking

Server timestamps are authoritative. One active timer per owner is enforced with a
partial unique index on `ended_at IS NULL`. Starting a timer creates an entry with no
end time; stopping it computes the duration. Summaries aggregate completed and active
time at note and owner scope.

## Assistant

The assistant route retrieves owner-scoped note snippets, tags, and outgoing links from
Lakebase first. Default retrieval remains PostgreSQL keyword/full-text search with
owner-scoped RLS. Count-intent prompts query active and archived note counts directly.
Retrieval-only answers remain concise and source citations link to `/notes/:id`.

Optional Model Serving generation uses AppKit OBO. `DATABRICKS_ENDPOINT` is the
preferred endpoint environment variable; `DATABRICKS_SERVING_ENDPOINT_NAME` remains
a compatibility alias. When no endpoint is configured, the route returns a
retrieval-only answer and remains fully usable without pgvector or embeddings.

Every user and assistant turn is persisted in `app.chat_messages`, scoped by
`user_id` through the same transaction-local `app.user_id` setting and forced RLS.
`GET /api/assistant/history` returns ordered turns for the authenticated owner.
The Assistant page loads this history on mount and resumes the conversation after
reloads.

## Frontend

The top-level layout has a persistent Knowledge Base brand and navigation for
Dashboard, Notes, Tags, Time, and Assistant. Pages use reusable `NoteCard`,
`TagBadge`, and `PriorityBadge` components. The Notes page includes quick creation,
search, tag/priority filters, archive control, and card rendering.

## Route Contract

The server registers 26 API routes plus the Express health route set specified in
`PLAN.md`. `/health` is unauthenticated and reports server availability. Every
`/api/*` route that reads or mutates tenant data requires a resolved owner, enforced
again by route SQL and RLS.

## RAG Template Upgrade Checklist

- [x] Keep Lakebase keyword/full-text retrieval as the default; no pgvector or
  embeddings endpoint required.
- [x] Keep count-intent fallback querying active and archived notes directly.
- [x] Add OBO-scoped `app.chat_messages` persistence and ordered history loading.
- [x] Keep Model Serving optional through `DATABRICKS_ENDPOINT`, with
  `DATABRICKS_SERVING_ENDPOINT_NAME` compatibility.
- [x] Preserve Notes, Tags, Time, Versions, Dashboard, routes, auth/OBO, and existing
  knowledge-base APIs.
