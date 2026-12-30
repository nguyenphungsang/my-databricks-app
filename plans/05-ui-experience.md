# 05 - UI Experience

## Objective

Upgrade the Assistant page into a polished RAG chat experience while preserving the existing Knowledge Base navigation, pages, and design system.

## Layout

- Preserve top navigation and Knowledge Base branding.
- Extend `AssistantPage.tsx`; do not create a parallel product shell.
- Add a dedicated chat layout:
  - session sidebar;
  - main conversation pane;
  - optional source panel.
- Keep existing Notes, Tags, Time, Dashboard, and Note Detail routes unchanged.
- On narrow screens, collapse session sidebar and keep latest prompt/response visible.

## Session Behavior

- Create a new chat from the first prompt.
- Show session title and relative update time.
- Select, resume, and delete existing chats.
- Display empty state for no chats.
- Show loading, retrieving, generating, complete, incomplete, and error states.
- Keep a visible retrieval-only degraded indicator.

## Message Behavior

- Stream assistant text into the current message.
- Disable duplicate submission while active.
- Enter sends; Shift+Enter inserts newline.
- Add stop/cancel interaction.
- Show source events before answer tokens.
- Render citations as links to `/notes/:id` or external URIs.
- Show source score/snippet metadata in a source panel.
- Preserve latest prompt/response on mobile.

## Status and Errors

- Status indicator shows:
  - retrieval;
  - embeddings;
  - model generation;
  - loading;
  - error;
  - degraded retrieval-only.
- UI errors remain generic and never expose model/database internals.
- Show reconnect/retry behavior for interrupted streams.
- Keep the existing compatibility endpoint visible as fallback during migration.

## Reuse

- Reuse existing Tailwind, Radix/shadcn patterns, spacing, and app components.
- Keep `NoteCard`, `TagBadge`, and `PriorityBadge` behavior unchanged.
- Reuse existing navigation and route definitions.
- Add only focused chat components/helpers.

## Accessibility

- Keyboard navigation for session list and chat input.
- Live-region announcements for stream completion/error.
- Sufficient contrast and visible focus states.
- Source links have descriptive labels.
- Stop/cancel controls have accessible names.

## Acceptance Criteria

- Chats can be created, resumed, deleted, and canceled.
- Streaming visibly updates without page refresh.
- Sources link to valid note detail pages.
- Narrow viewport remains usable.
- Existing Knowledge Base pages remain unchanged.

