export interface RagSource {
  chunkId: string;
  noteId: string | null;
  sourceType: 'knowledge_base_note' | 'external';
  sourceId: string | null;
  title: string;
  uri: string | null;
  snippet: string;
  similarity: number;
  metadata: Record<string, unknown>;
}

export interface RagChunk {
  sourceType: 'knowledge_base_note' | 'external';
  sourceNoteId: string | null;
  sourceId: string | null;
  sourceTitle: string;
  sourceUri: string | null;
  chunkIndex: number;
  chunkText: string;
  contentHash: string;
  sourceHash: string;
  metadata: Record<string, unknown>;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  sources: RagSource[];
  status: 'complete' | 'incomplete' | 'error';
  createdAt: string;
  completedAt: string | null;
}
