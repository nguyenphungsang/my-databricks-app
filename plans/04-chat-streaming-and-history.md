# 04 - Streaming and Chat History

## Objective

Add resumable chat sessions, streamed assistant responses, source events, and Lakebase-backed ordered history.

## API Contract

Add:

- `GET /api/assistant/status`
- `GET /api/assistant/chats`
- `POST /api/assistant/chats`
- `GET /api/assistant/chats/:chatId`
- `DELETE /api/assistant/chats/:chatId`
- `POST /api/assistant/chats/:chatId/messages`

Keep:

- `POST /api/assistant/chat`
- `GET /api/assistant/history`

The old endpoints remain compatibility paths during migration. New UI uses session endpoints.

## Streaming Protocol

Use server-sent events or a streaming HTTP response supported by AppKit.

Events:

1. `retrieving`: retrieval started.
2. `sources`: retrieved source metadata.
3. `token`: answer text chunk.
4. `done`: chat ID, message ID, complete status.
5. `error`: safe client error.

The protocol must support cancellation and reconnect behavior. On disconnect:

- abort provider work;
- stop database completion writes;
- mark an incomplete assistant message if a partial response was persisted;
- never leave a false complete message.

Apply server-side maximum answer length, request timeout, and message length limits.

## Persistence

- Create a chat session on the first user prompt.
- Persist user message before retrieval.
- Persist source metadata with assistant message.
- Persist assistant message only after stream completion, or persist partial/incomplete safely on disconnect.
- Assign session title from the first prompt with a bounded title length.
- Update session `updated_at`/`last_message_at`.
- Return ordered history chronologically.
- Existing `app.chat_messages` rows must remain readable; migration to session tables must be explicit and reversible.

## Concurrency

- One request cannot modify another owner's chat.
- Owner-aware session/message predicates and RLS enforce isolation.
- Serialize writes for a single chat or retry safely on conflicts.
- A stale chat ID must return 404, not reveal another owner's existence.
- Concurrent requests in one chat must preserve message order deterministically.

## Compatibility

- Existing Assistant page initially consumes `/api/assistant/chat`.
- New UI uses session streaming endpoints.
- Existing history endpoint remains until tests and UI no longer depend on it.
- Existing chat messages remain visible in a compatibility view or migration path.

## Failure Behavior

- Missing identity: 401.
- Missing chat/session: 404.
- Invalid chat ID/message: 400.
- Retrieval failure: 503.
- Serving failure: 502.
- Database failure: 500 generic.
- Client disconnect: incomplete status, no leaked provider error.

## Acceptance Criteria

- Tokens appear before response completion.
- A chat can be resumed after reload.
- Sources survive reload/reconnect.
- Partial responses are marked incomplete and never shown as complete.
- Existing history remains readable.
- Cross-owner session/message access fails.

