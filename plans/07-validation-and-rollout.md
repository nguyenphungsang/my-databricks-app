# 07 - Validation and Rollout

## Objective

Define the complete test, validation, rollout, and rollback sequence for the full RAG Chat App.

## Automated Tests

Add focused unit/integration coverage for:

- migration idempotency and RLS owner isolation;
- existing `app.chat_messages` migration compatibility;
- deterministic chunking and overlap;
- embedding dimension validation;
- note reindex reconciliation;
- pgvector cosine retrieval and top-k;
- source filtering and current note status;
- prompt context truncation/citation construction;
- chat-session ownership and message ordering;
- streaming completion/disconnect behavior;
- degraded retrieval-only behavior;
- compatibility `/api/assistant/chat` and history;
- existing 26 Knowledge Base routes and `/health`.

## Quality Commands

Run:

```text
npm run typecheck
npm run lint
npm test
npm run build
```

Fix failures introduced by RAG implementation. Existing unrelated failures must be reported separately.

## Local Smoke Tests

Verify:

- app startup with Lakebase configured;
- migration success;
- pgvector extension/vector type;
- initial note ingestion;
- changed-note reindex;
- semantic retrieval for known note content;
- source links to `/notes/:id`;
- streaming chat response;
- retrieval-only degraded response;
- chat create/resume/delete;
- reload history;
- cross-user isolation;
- existing Knowledge Base pages/routes.

## Retrieval Quality

- Create a representative question set from existing notes.
- Compare semantic retrieval precision/recall.
- Inspect source citations against note IDs.
- Confirm chunk boundaries do not split important content.
- Tune top-k, score threshold, chunk size, overlap, and context budget.
- Test ambiguous questions and insufficient-context questions.
- Confirm count-intent behavior remains correct if the compatibility Assistant is used.

## Rollout

1. Confirm workspace/profile and Lakebase create/reuse decision.
2. Deploy migrations.
3. Verify RLS and vector type.
4. Run initial note ingestion.
5. Verify semantic retrieval locally.
6. Deploy retrieval-only compatibility mode.
7. Enable chat generation endpoint.
8. Enable streaming UI/session endpoints.
9. Verify deployed identity and `/health`.
10. Verify deployed retrieval/generation/history/citations.
11. Inspect logs and RAG metrics.
12. Keep compatibility endpoints until tests/UI migration is complete.

Production deployment requires explicit user confirmation before deployment.

## Rollback

- Disable generation endpoint: degraded retrieval-only.
- Disable streaming UI: compatibility Assistant.
- Disable ingestion: existing full-text search remains.
- Database rollback: additive migration compatibility only; do not delete current data.
- Restore prior endpoint alias behavior if compatibility tests fail.

## Acceptance Criteria

- All validation commands pass.
- Representative RAG questions produce grounded answers and valid sources.
- Chat history and RAG data remain owner-isolated.
- Existing Knowledge Base behavior remains intact.
- Deployed app starts, is healthy, streams generation, resumes history, and returns valid citations.
