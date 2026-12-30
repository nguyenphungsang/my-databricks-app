import type { Application, Request, Response } from 'express';
import { z } from 'zod';
import { chunkText, hashText } from './chunking';
import { embedTexts } from './embedding';
import { loadRagConfig } from './config';
import {
  withUserTransaction,
  type KnowledgeBaseDatabase,
  type UserScopedClient,
} from '../routes/knowledge-base/database';
import type { RagSource } from './types';
import {
  resolveReferenceFromHistory,
  runKeywordFallback,
} from '../routes/knowledge-base/assistant-routes';

export interface RagAppKit {
  lakebase: KnowledgeBaseDatabase;
  asUser?(req: Request): {
    serving(alias?: string): {
      invoke(body: Record<string, unknown>): Promise<unknown>;
    };
  };
  server: { extend(register: (app: Application) => void): void };
}

type NoteRow = {
  id: string;
  title: string;
  content: string;
  status: string;
  priority: string;
  updated_at: string;
  created_at: string;
};

type RagDocumentRow = {
  id: string;
  source_note_id: string | null;
  source_title: string;
  source_uri: string | null;
  chunk_text: string;
  similarity: number;
  metadata: Record<string, unknown>;
  content: string;
  status: string;
  created_at: string;
  updated_at: string;
  tags: Array<{ id: string | number; name: string }>;
};

const messageSchema = z.object({
  message: z.string().trim().min(1).max(4000),
});
const titleSchema = z.object({
  title: z.string().trim().max(120).optional(),
});

function requireUser(req: Request, res: Response): string | null {
  const userId = req.get('x-forwarded-user')?.trim();
  if (userId) return userId;
  if (process.env.NODE_ENV === 'development') {
    return process.env.LOCAL_DEV_USER_ID?.trim() || 'local-dev';
  }
  res.status(401).json({ error: 'Authenticated user identity is required' });
  return null;
}

function servingInvoker(appkit: RagAppKit, req: Request, alias: string) {
  if (!appkit.asUser) throw new Error('AppKit user serving is unavailable');
  return appkit.asUser(req).serving(alias);
}

function extractAnswer(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as Record<string, unknown>;
  if (Array.isArray(record.choices)) {
    const message = (record.choices[0] as Record<string, unknown> | undefined)?.message;
    if (message && typeof message === 'object') {
      const content = (message as Record<string, unknown>).content;
      if (typeof content === 'string') return content.trim();
    }

  }
  if (Array.isArray(record.predictions) && typeof record.predictions[0] === 'string') {
    return record.predictions[0].trim();
  }
  return '';
}

function groundedAnswer(sources: RagSource[]): string {
  if (sources.length === 0) {
    return 'No matching notes were found in your knowledge base.';
  }
  return sources.map((source) => (
    `${source.title} (Note ${source.noteId ?? source.sourceId})\n` +
    `Status: ${source.metadata.status === 'archived' ? 'archived' : 'active'}\n` +
    `Tags: ${String(source.metadata.tags ?? 'none')}\n` +
    `Created timestamp: ${String(source.metadata.createdAt ?? 'unavailable')}\n` +
    `Updated timestamp: ${String(source.metadata.updatedAt ?? 'unavailable')}\n` +
    `Full note content:\n${String(source.metadata.fullContent ?? source.snippet ?? '')}`
  )).join('\n\n');
}

function vectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}

function isLatestIntent(message: string): boolean {
  return /latest|newest|most recent|last created|recently created/i.test(message);
}

function isUpdatedIntent(message: string): boolean {
  return /most recently updated|latest update|last updated|recently updated/i.test(message);
}

function extractNoteTarget(message: string): string {
  const idMatch = message.match(/\b(?:note\s*)?#?(\d{1,19})\b/i);
  if (idMatch) return idMatch[1];
  const cleaned = message
    .replace(/^(?:what(?:'s| is)\s+)?(?:the\s+)?(?:content(?:\s+of)?|what is in|what's in|in|show me|tell me|give me|show it again|what about its tags)\s*/i, '')
    .replace(/^(?:of\s+)/i, '')
    .replace(/^(?:the\s+)?(?:note\s+)?/i, '')
    .replace(/\s+(?:note|content|details?)$/i, '')
    .replace(/[?"'.]+$/g, '')
    .trim();
  return cleaned;
}

function isContentIntent(message: string): boolean {
  return /content of|what is in|what's in|what is the content|what(?:'s| is) the content now|content now|show (?:me )?(?:the )?(?:content|details)|tell me about|are you sure|show it again|what about its tags/i.test(message);
}

function isCountIntent(message: string): boolean {
  return /how many|count|total|number of/i.test(message) && /note/i.test(message);
}

function isListAllIntent(message: string): boolean {
  return /list all|list all of them|list all them|show all notes|what notes do i have|all of them|all them/i.test(message);
}

async function smartNoteContext(
  database: KnowledgeBaseDatabase,
  userId: string,
  message: string,
  resolvedTarget?: string
): Promise<{ context: string; sources: RagSource[] } | null> {
  const latest = isLatestIntent(message) || isUpdatedIntent(message);
  const content = isContentIntent(message);
  if (!latest && !content) return null;
  const includeArchived = /archived/i.test(message);
  const target = content
    ? (resolvedTarget ?? extractNoteTarget(message))
    : '';
  return withUserTransaction(database, userId, async (client) => {
    let result;
    if (latest) {
      const order = isUpdatedIntent(message) ? 'n.updated_at DESC' : 'n.created_at DESC';
      result = await client.query<RagDocumentRow & Record<string, unknown>>(
        `SELECT n.id::text AS id,n.id::text AS source_note_id,n.title AS source_title,
                '/notes/' || n.id::text AS source_uri,n.content,n.status,n.created_at::text,
                n.updated_at::text,n.content AS chunk_text,
                COALESCE((
                  SELECT json_agg(json_build_object('id',t.id,'name',t.name) ORDER BY t.normalized_name)
                  FROM app.note_tags nt JOIN app.tags t
                    ON t.user_id=nt.user_id AND t.id=nt.tag_id
                  WHERE nt.user_id=n.user_id AND nt.note_id=n.id
                ),'[]'::json) AS tags,
                1 AS similarity,'{}'::jsonb AS metadata
         FROM app.notes n WHERE n.user_id=$1
           AND ($2 OR n.status <> 'archived')
         ORDER BY ${order},n.id DESC LIMIT 1`,
        [userId, includeArchived]
      );
    } else {
      result = await client.query<RagDocumentRow & Record<string, unknown>>(
        `SELECT n.id::text AS id,n.id::text AS source_note_id,n.title AS source_title,
                '/notes/' || n.id::text AS source_uri,n.content,n.status,n.created_at::text,
                n.updated_at::text,n.content AS chunk_text,
                COALESCE((
                  SELECT json_agg(json_build_object('id',t.id,'name',t.name) ORDER BY t.normalized_name)
                  FROM app.note_tags nt JOIN app.tags t
                    ON t.user_id=nt.user_id AND t.id=nt.tag_id
                  WHERE nt.user_id=n.user_id AND nt.note_id=n.id
                ),'[]'::json) AS tags,
                1 AS similarity,'{}'::jsonb AS metadata
         FROM app.notes n
         WHERE n.user_id=$1
           AND ($2 OR n.status <> 'archived')
           AND (
             n.id::text=$3
             OR lower(n.title) LIKE '%' || lower($3) || '%'
           )
         ORDER BY CASE WHEN n.id::text=$3 THEN 0 ELSE 1 END,
                  CASE WHEN lower(n.title)=lower($3) THEN 0 ELSE 1 END,
                  n.updated_at DESC LIMIT 1`,
        [userId, includeArchived, target]
      );
    }
    const row = result.rows[0];
    if (!row) {
      const context = latest
        ? 'You have no notes, so there is no latest or most recently updated note.'
        : (resolvedTarget
            ? `No note matched "${resolvedTarget}" in your Lakebase notes.`
            : 'I could not determine which note you meant from the recent conversation.');
      return { context, sources: [] };
    }
    const tags = Array.isArray(row.tags) ? row.tags.map((tag) => tag.name).join(', ') : '';
    const context = [
      `Note ID: ${row.source_note_id}`,
      `Title: ${row.source_title}`,
      `Status: ${row.status === 'archived' ? 'archived' : 'active'}`,
      `Tags: ${tags || 'none'}`,
      `Created timestamp: ${row.created_at}`,
      `Updated timestamp: ${row.updated_at}`,
      `Full note content:\n${row.content}`,
    ].join('\n');
    return {
      context,
      sources: [{
        chunkId: `direct-${row.source_note_id}`,
        noteId: row.source_note_id,
        sourceType: 'knowledge_base_note',
        sourceId: null,
        title: row.source_title,
        uri: row.source_uri,
        snippet: row.content,
        similarity: 1,
        metadata: {
          status: row.status,
          tags,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          fullContent: row.content,
        },
      }],
    };
  });
}

async function readNoteForReindex(
  client: UserScopedClient,
  userId: string,
  noteId: string
): Promise<NoteRow | null> {
  const result = await client.query<NoteRow & Record<string, unknown>>(
    `SELECT id::text AS id,title,content,status,priority,updated_at::text
     FROM app.notes WHERE user_id=$1 AND id=$2`,
    [userId, noteId]
  );
  return result.rows[0] ?? null;
}

export async function reindexNoteForRequest(
  appkit: RagAppKit,
  req: Request,
  userId: string,
  noteId: string
): Promise<void> {
  const config = loadRagConfig();
  const note = await withUserTransaction(appkit.lakebase, userId, (client) =>
    readNoteForReindex(client, userId, noteId)
  );
  if (!note || note.status === 'archived') {
    await deleteNoteChunks(appkit.lakebase, userId, noteId);
    return;
  }
  const sourceText = `${note.title}\n\n${note.content}`;
  const sourceHash = hashText(sourceText);
  const chunks = chunkText(sourceText, config.chunkCharacters, config.chunkOverlapCharacters);
  if (chunks.length === 0) {
    await deleteNoteChunks(appkit.lakebase, userId, noteId);
    return;
  }
  const vectors = await embedTexts(
    servingInvoker(appkit, req, 'embeddings'),
    chunks.map((chunk) => chunk.chunkText),
    config.embeddingDimension,
    config.embeddingEndpoint
  );
  await replaceNoteChunks(
    appkit.lakebase,
    userId,
    note,
    sourceHash,
    chunks,
    vectors,
    { priority: note.priority, status: note.status, updatedAt: note.updated_at }
  );
}

async function readNotes(client: UserScopedClient, userId: string): Promise<NoteRow[]> {
  const result = await client.query<NoteRow & Record<string, unknown>>(
    `SELECT id::text AS id, title, content, status, priority, updated_at::text
     FROM app.notes WHERE user_id = $1 ORDER BY id`,
    [userId]
  );
  return result.rows;
}

async function replaceNoteChunks(
  database: KnowledgeBaseDatabase,
  userId: string,
  note: NoteRow,
  sourceHash: string,
  chunks: Array<{ chunkIndex: number; chunkText: string; contentHash: string }>,
  vectors: number[][],
  metadata: Record<string, unknown>
): Promise<number> {
  let inserted = 0;
  await withUserTransaction(database, userId, async (client) => {
    await client.query(
      `DELETE FROM app.rag_documents
       WHERE user_id = $1 AND source_type = 'knowledge_base_note' AND source_note_id = $2`,
      [userId, note.id]
    );
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      const vector = vectors[index];
      if (!vector || vector.length === 0) continue;
      await client.query(
        `INSERT INTO app.rag_documents (
           user_id, source_type, source_note_id, source_title, source_uri,
           chunk_index, chunk_text, embedding, content_hash, source_hash, metadata
         ) VALUES ($1,'knowledge_base_note',$2,$3,$4,$5,$6,$7::vector,$8,$9,$10::jsonb)`,
        [
          userId,
          note.id,
          note.title,
          `/notes/${note.id}`,
          chunk.chunkIndex,
          chunk.chunkText,
          vectorLiteral(vector),
          chunk.contentHash,
          sourceHash,
          JSON.stringify(metadata),
        ]
      );
      inserted += 1;
    }
  });
  return inserted;
}

async function deleteNoteChunks(
  database: KnowledgeBaseDatabase,
  userId: string,
  noteId: string
): Promise<void> {
  await withUserTransaction(database, userId, async (client) => {
    await client.query(
      `DELETE FROM app.rag_documents
       WHERE user_id = $1 AND source_type = 'knowledge_base_note' AND source_note_id = $2`,
      [userId, noteId]
    );
  });
}

async function retrieve(
  database: KnowledgeBaseDatabase,
  userId: string,
  questionVector: number[],
  topK: number
): Promise<RagSource[]> {
  return withUserTransaction(database, userId, async (client) => {
    const result = await client.query<RagDocumentRow & Record<string, unknown>>(
      `SELECT rd.id::text AS id,
              rd.source_note_id::text AS source_note_id,
              rd.source_title,
              rd.source_uri,
              rd.chunk_text,
              rd.metadata,
              n.content,
              n.status,
              n.created_at::text,
              n.updated_at::text,
              COALESCE((
                SELECT json_agg(json_build_object('id',t.id,'name',t.name) ORDER BY t.normalized_name)
                FROM app.note_tags nt JOIN app.tags t
                  ON t.user_id=nt.user_id AND t.id=nt.tag_id
                WHERE nt.user_id=n.user_id AND nt.note_id=n.id
              ),'[]'::json) AS tags,
              1 - (rd.embedding <=> $2::vector) AS similarity
       FROM app.rag_documents rd
       JOIN app.notes n
         ON n.user_id = rd.user_id AND n.id = rd.source_note_id
       WHERE rd.user_id = $1
         AND rd.source_type = 'knowledge_base_note'
         AND n.status <> 'archived'
       ORDER BY rd.embedding <=> $2::vector ASC
       LIMIT $3`,
      [userId, vectorLiteral(questionVector), topK]
    );
    return result.rows.map((row) => ({
      chunkId: row.id,
      noteId: row.source_note_id,
      sourceType: 'knowledge_base_note',
      sourceId: null,
      title: row.source_title,
      uri: row.source_uri,
      snippet: row.chunk_text,
      similarity: Number(row.similarity),
      metadata: {
        ...(row.metadata ?? {}),
        status: row.status,
        tags: Array.isArray(row.tags) ? row.tags.map((tag) => tag.name).join(', ') : '',
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        fullContent: row.content,
      },
    }));
  });
}

function writeSse(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function errorDetails(error: unknown): { message: string; code: string | undefined } {
  if (!error || typeof error !== 'object') {
    return { message: String(error), code: undefined };
  }
  const record = error as Record<string, unknown>;
  return {
    message: typeof record.message === 'string' ? record.message : String(error),
    code: typeof record.code === 'string' ? record.code : undefined,
  };
}

function logRagError(operation: string, error: unknown): void {
  const details = errorDetails(error);
  console.error(`[rag] ${operation}:`, {
    message: details.message,
    code: details.code,
    error,
  });
}

function fallbackSource(source: {
  id: string | number;
  title: string;
  snippet?: string;
  status?: string;
  created_at?: string;
  updated_at?: string;
  content?: string;
  tags?: Array<{ id: string | number; name: string }>;
}): RagSource {
  const noteId = String(source.id);
  return {
    chunkId: `keyword-${noteId}`,
    noteId,
    sourceType: 'knowledge_base_note',
    sourceId: null,
    title: source.title,
    uri: `/notes/${noteId}`,
    snippet: source.snippet ?? '',
    similarity: 0,
    metadata: {
      retrieval: 'lakebase-keyword',
      status: source.status,
      tags: source.tags?.map((tag) => tag.name).join(', ') ?? '',
      createdAt: source.created_at,
      updatedAt: source.updated_at,
      fullContent: source.content ?? source.snippet ?? '',
    },
  };
}

export function setupRagRoutes(appkit: RagAppKit): void {
  const config = loadRagConfig();
  appkit.server.extend((app) => {
    app.get('/api/rag/status', (_req, res) => {
      res.json({
        status: 'ok',
        mode: 'rag',
        chatEndpoint: config.chatEndpoint,
        embeddingEndpoint: config.embeddingEndpoint,
        embeddingDimension: config.embeddingDimension,
      });
    });

    app.post('/api/rag/reindex', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const summary = { created: 0, updated: 0, deleted: 0, skipped: 0, failed: 0 };
      try {
        const notes = await withUserTransaction(appkit.lakebase, userId, (client) => readNotes(client, userId));
        for (const note of notes) {
          if (note.status === 'archived') {
            await deleteNoteChunks(appkit.lakebase, userId, note.id);
            summary.deleted += 1;
            continue;
          }
          const sourceText = `${note.title}\n\n${note.content}`;
          const sourceHash = hashText(sourceText);
          const chunks = chunkText(sourceText, config.chunkCharacters, config.chunkOverlapCharacters);
          if (chunks.length === 0) {
            summary.skipped += 1;
            continue;
          }
          try {
            const vectors = await embedTexts(
              servingInvoker(appkit, req, 'embeddings'),
              chunks.map((chunk) => chunk.chunkText),
              config.embeddingDimension,
              config.embeddingEndpoint
            );
            const inserted = await replaceNoteChunks(
              appkit.lakebase,
              userId,
              note,
              sourceHash,
              chunks,
              vectors,
              { priority: note.priority, status: note.status, updatedAt: note.updated_at }
            );
            summary.created += inserted;
          } catch (error) {
            console.error('[rag] Note reindex failed:', { noteId: note.id, error });
            summary.failed += 1;
          }
        }
        return res.json(summary);
      } catch (error) {
        console.error('[rag] Reindex failed:', error);
        return res.status(502).json({ error: 'Reindex failed' });
      }
    });

    app.post('/api/rag/retrieve', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const parsed = messageSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid question' });
      try {
        const vectors = await embedTexts(
          servingInvoker(appkit, req, 'embeddings'),
          [parsed.data.message],
        config.embeddingDimension,
        config.embeddingEndpoint
        );
        if (!vectors[0] || vectors[0].length !== config.embeddingDimension) {
          throw new Error('Embedding unavailable after per-item retry');
        }
        const sources = await retrieve(appkit.lakebase, userId, vectors[0], config.topK);
        return res.json({ sources });
      } catch (error) {
        console.error('[rag] Retrieval failed:', error);
        return res.status(503).json({ error: 'Retrieval unavailable' });
      }
    });

    app.post('/api/rag/chats', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const titleParsed = titleSchema.safeParse(req.body);
      const title = titleParsed.success && titleParsed.data.title
        ? titleParsed.data.title
        : 'New chat';
      try {
        const result = await withUserTransaction(appkit.lakebase, userId, async (client) => (
          client.query<{ id: string }>(
            `INSERT INTO app.chat_sessions (user_id,title) VALUES ($1,$2)
             RETURNING id::text AS id`,
            [userId, title]
          )
        ));
        return res.status(201).json({ id: result.rows[0].id, title });
      } catch (error) {
        console.error('[rag] Create chat failed:', error);
        return res.status(500).json({ error: 'Failed to create chat' });
      }
    });

    app.get('/api/rag/chats', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      try {
        const result = await withUserTransaction(appkit.lakebase, userId, (client) => (
          client.query(
            `SELECT s.id::text AS id,s.title,s.created_at::text,s.updated_at::text,
                    s.last_message_at::text,
                    (SELECT count(*)::int FROM app.rag_chat_messages m
                     WHERE m.user_id=s.user_id AND m.chat_session_id=s.id) AS message_count
             FROM app.chat_sessions s
             WHERE s.user_id=$1 ORDER BY s.updated_at DESC,s.id DESC`,
            [userId]
          )
        ));
        return res.json({ chats: result.rows });
      } catch (error) {
        console.error('[rag] List chats failed:', error);
        return res.status(500).json({ error: 'Failed to list chats' });
      }
    });

    app.get('/api/rag/chats/:chatId', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      try {
        const result = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const session = await client.query(
            `SELECT id::text AS id,title,created_at::text,updated_at::text,last_message_at::text
             FROM app.chat_sessions WHERE user_id=$1 AND id=$2`,
            [userId, req.params.chatId]
          );
          if (session.rows.length === 0) return null;
          const messages = await client.query(
            `SELECT id::text AS id,chat_session_id::text AS session_id,role,content,sources,status,
                    created_at::text,completed_at::text
             FROM app.rag_chat_messages
             WHERE user_id=$1 AND chat_session_id=$2
             ORDER BY created_at ASC,id ASC`,
            [userId, req.params.chatId]
          );
          return { session: session.rows[0], messages: messages.rows };
        });
        if (!result) return res.status(404).json({ error: 'Chat not found' });
        return res.json(result);
      } catch (error) {
        console.error('[rag] Load chat failed:', error);
        return res.status(500).json({ error: 'Failed to load chat' });
      }
    });

    app.delete('/api/rag/chats/:chatId', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      try {
        await withUserTransaction(appkit.lakebase, userId, (client) => (
          client.query(
            `DELETE FROM app.chat_sessions WHERE user_id=$1 AND id=$2`,
            [userId, req.params.chatId]
          )
        ));
        return res.status(204).end();
      } catch (error) {
        console.error('[rag] Delete chat failed:', error);
        return res.status(500).json({ error: 'Failed to delete chat' });
      }
    });

    app.post('/api/rag/chats/:chatId/messages', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const parsed = messageSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid message' });
      let resolvedTarget: string | undefined;
      try {
        const session = await withUserTransaction(appkit.lakebase, userId, (client) => (
          client.query(
            `SELECT 1 FROM app.chat_sessions WHERE user_id=$1 AND id=$2`,
            [userId, req.params.chatId]
          )
        ));
        if (session.rows.length === 0) {
          return res.status(404).json({ error: 'Chat not found' });
        }
        await withUserTransaction(appkit.lakebase, userId, (client) => (
          client.query(
            `INSERT INTO app.rag_chat_messages
               (user_id,chat_session_id,role,content,sources,status)
             VALUES ($1,$2,'user',$3,'[]'::jsonb,'complete')`,
            [userId, req.params.chatId, parsed.data.message]
          )
        ));
        const history = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query<{
            role: string;
            content: string;
            sources: unknown;
          }>(
            `SELECT role,content,sources FROM app.rag_chat_messages
             WHERE user_id=$1 AND chat_session_id=$2
             ORDER BY created_at DESC,id DESC LIMIT 10`,
            [userId, req.params.chatId]
          );
          return result.rows.reverse();
        });
        resolvedTarget = resolveReferenceFromHistory(history);
        const directCountOrList = isCountIntent(parsed.data.message)
          || isListAllIntent(parsed.data.message);
        const directFallback = directCountOrList
          ? await runKeywordFallback(
              appkit,
              userId,
              parsed.data.message,
              resolvedTarget
            )
          : undefined;
        const smart = await smartNoteContext(
          appkit.lakebase,
          userId,
          parsed.data.message,
          resolvedTarget
        );
        let sources: RagSource[];
        let context: string;
        if (directFallback) {
          sources = directFallback.sources.map(fallbackSource);
          context = directFallback.answer;
        } else if (smart) {
          sources = smart.sources;
          context = smart.context;
        } else {
          const vectors = await embedTexts(
          servingInvoker(appkit, req, 'embeddings'),
          [parsed.data.message],
          config.embeddingDimension,
          config.embeddingEndpoint
          );
          sources = await retrieve(appkit.lakebase, userId, vectors[0], config.topK);
          context = sources.map((source) =>
            `Note ID: ${source.noteId ?? source.sourceId}\nTitle: ${source.title}\nStatus: ${source.metadata.status === 'archived' ? 'archived' : 'active'}\nTags: ${String(source.metadata.tags ?? 'none')}\nCreated timestamp: ${String(source.metadata.createdAt ?? '')}\nUpdated timestamp: ${String(source.metadata.updatedAt ?? '')}\nFull note content:\n${String(source.metadata.fullContent ?? source.snippet)}`
          ).join('\n\n');
        }

        function deterministicContentAnswer(sources: RagSource[]): string {
          if (sources.length === 0) {
            return resolvedTarget
              ? `No note matched "${resolvedTarget}" in your Lakebase notes.`
              : 'I could not determine which note you meant from the recent conversation.';
          }
          return sources.map((source) => (
            `The content of "${source.title}" (Note ${source.noteId ?? source.sourceId}) is:\n` +
            String(source.metadata.fullContent ?? source.snippet ?? '')
          )).join('\n\n');
        }
        const historyText = history.map((row) => `${row.role}: ${row.content}`).join('\n');
        const contentIntent = isContentIntent(parsed.data.message);
        const payload = await servingInvoker(appkit, req, 'chat').invoke({
          messages: [
            {
              role: 'system',
              content: `Answer clearly, concisely, and factually using ONLY the retrieved note context below. Never invent content. Always reference exact Note ID, Title, and timestamps when relevant. Preserve exact numbered item line breaks when quoting content. If context is insufficient, say so.\n\nRecent conversation:\n${historyText || 'None'}\n\nRetrieved notes:\n${context || 'No matching notes.'}`,
            },
            { role: 'user', content: parsed.data.message },
          ],
          max_tokens: Math.ceil(config.maxAnswerCharacters / 3),
        });
        const modelAnswer = extractAnswer(payload).trim();
        const modelSaidNoMatch = /no matching (?:note|notes)/i.test(modelAnswer);
        const latestIntent = isLatestIntent(parsed.data.message) || isUpdatedIntent(parsed.data.message);
        const answer =
          directFallback && (!modelAnswer || modelSaidNoMatch)
            ? directFallback.answer
            : contentIntent && sources.length === 0
              ? deterministicContentAnswer(sources)
              : latestIntent && sources.length === 0
                ? 'You have no notes, so there is no latest or most recently updated note.'
                : contentIntent && (modelSaidNoMatch || !modelAnswer)
                  ? deterministicContentAnswer(sources)
                  : modelSaidNoMatch && sources.length > 0
                    ? groundedAnswer(sources)
                    : modelAnswer
                      || directFallback?.answer
                      || (contentIntent
                          ? deterministicContentAnswer(sources)
                          : groundedAnswer(sources));
        await withUserTransaction(appkit.lakebase, userId, async (client) => {
          await client.query(
            `INSERT INTO app.rag_chat_messages
               (user_id,chat_session_id,role,content,sources,status,completed_at)
             VALUES ($1,$2,'assistant',$3,$4::jsonb,'complete',NOW())`,
            [userId, req.params.chatId, answer, JSON.stringify(sources)]
          );
          await client.query(
            `UPDATE app.chat_sessions
             SET title=CASE WHEN title='New chat' THEN
                    CASE WHEN length(regexp_replace(btrim($3), '\s+', ' ', 'g')) > 42
                      THEN left(regexp_replace(btrim($3), '\s+', ' ', 'g'), 39) || '...'
                      ELSE regexp_replace(btrim($3), '\s+', ' ', 'g')
                    END
                  ELSE title END,
                 updated_at=NOW(),last_message_at=NOW()
             WHERE user_id=$1 AND id=$2`,
            [userId, req.params.chatId, parsed.data.message]
          );
        });
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.flushHeaders();
        writeSse(res, 'sources', sources);
        const chunkSize = 24;
        for (let offset = 0; offset < answer.length; offset += chunkSize) {
          writeSse(res, 'token', answer.slice(offset, offset + chunkSize));
        }
        writeSse(res, 'done', { chatId: req.params.chatId, complete: true });
        return res.end();
      } catch (error) {
        logRagError('RAG chat failed; attempting Lakebase keyword fallback', error);
        let fallback;
        try {
          fallback = await runKeywordFallback(
            appkit,
            userId,
            parsed.data.message,
            resolvedTarget
          );
        } catch (fallbackError) {
          logRagError('Lakebase keyword fallback failed', fallbackError);
          const details = errorDetails(fallbackError);
          return res.status(502).json({
            error: `RAG and Lakebase fallback failed: ${details.message}${details.code ? ` (${details.code})` : ''}`,
          });
        }
        const fallbackSources = fallback.sources.map(fallbackSource);
        try {
          await withUserTransaction(appkit.lakebase, userId, async (client) => {
            await client.query(
              `INSERT INTO app.rag_chat_messages
                 (user_id,chat_session_id,role,content,sources,status,completed_at)
               VALUES ($1,$2,'assistant',$3,$4::jsonb,'complete',NOW())`,
              [userId, req.params.chatId, fallback.answer, JSON.stringify(fallbackSources)]
            );
            await client.query(
              `UPDATE app.chat_sessions SET updated_at=NOW(),last_message_at=NOW()
               WHERE user_id=$1 AND id=$2`,
              [userId, req.params.chatId]
            );
          });
        } catch (persistError) {
          logRagError('Fallback answer persistence failed; continuing stream', persistError);
        }
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.flushHeaders();
        writeSse(res, 'sources', fallbackSources);
        const chunkSize = 24;
        for (let offset = 0; offset < fallback.answer.length; offset += chunkSize) {
          writeSse(res, 'token', fallback.answer.slice(offset, offset + chunkSize));
        }
        writeSse(res, 'done', { chatId: req.params.chatId, complete: true, mode: 'keyword-fallback' });
        return res.end();
      }
    });
  });
}
