import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Bot,
  LoaderCircle,
  MessageSquare,
  Plus,
  Send,
  Trash2,
  UserRound,
} from 'lucide-react';
import { Link } from 'react-router';

type RagSource = {
  chunkId: string;
  noteId: string | null;
  title: string;
  uri: string | null;
  snippet: string;
  similarity: number;
};

type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  sources?: RagSource[];
};

type ChatSession = {
  id: string;
  title: string;
  updated_at: string;
  message_count?: number;
};

type RagStatus = {
  status?: string;
  mode?: string;
  chatEndpoint?: string;
  embeddingEndpoint?: string;
  embeddingDimension?: number;
};

function parseSseBlock(block: string): { event: string; data: string } | null {
  const lines = block.split('\n');
  let event = 'message';
  let data = '';
  for (const line of lines) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  return data ? { event, data } : null;
}

async function apiError(response: Response): Promise<string> {
  try {
    const payload = await response.json() as { error?: unknown };
    if (typeof payload.error === 'string' && payload.error.trim()) return payload.error;
  } catch {
    // Fall through to the status message.
  }
  return `Request failed (${response.status}).`;
}

function dedupeSessions(sessions: ChatSession[]): ChatSession[] {
  return [...new Map(sessions.map((session) => [session.id, session])).values()];
}

function autoTitle(prompt: string): string {
  const clean = prompt.trim().replace(/\s+/g, ' ');
  return clean.length > 42 ? `${clean.slice(0, 39).trimEnd()}...` : clean;
}

export function AssistantPage() {
  const [status, setStatus] = useState<RagStatus>({});
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [chatId, setChatId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [isCreatingChat, setIsCreatingChat] = useState(false);
  const [error, setError] = useState('');
  const messageAreaRef = useRef<HTMLDivElement>(null);
  const isCreatingChatRef = useRef(false);

  async function loadChats() {
    const response = await fetch('/api/rag/chats');
    if (!response.ok) throw new Error(await apiError(response));
    const payload = await response.json() as { chats?: ChatSession[] };
    const chats = dedupeSessions(payload.chats ?? []);
    setSessions(chats);
    return chats;
  }

  async function createChat(title = 'New chat') {
    const response = await fetch('/api/rag/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: autoTitle(title) || 'New chat' }),
    });
    if (!response.ok) throw new Error(await apiError(response));
    const session = await response.json() as { id: string; title: string };
    const nextSession: ChatSession = {
      id: session.id,
      title: session.title,
      updated_at: new Date().toISOString(),
      message_count: 0,
    };
    setSessions((current) => dedupeSessions([nextSession, ...current]));
    setChatId(session.id);
    setMessages([]);
    await loadChats();
    return session.id;
  }

  async function loadChat(id: string) {
    const response = await fetch(`/api/rag/chats/${id}`);
    if (!response.ok) throw new Error(await apiError(response));
    const payload = await response.json() as {
      messages?: Array<{ role: 'user' | 'assistant'; content: string; sources?: RagSource[] }>;
    };
    setChatId(id);
    setMessages((payload.messages ?? []).map(({ role, content, sources }) => ({
      role,
      content,
      sources: sources ?? [],
    })));
  }

  async function handleNewChat() {
    if (isCreatingChatRef.current) return;
    isCreatingChatRef.current = true;
    setIsCreatingChat(true);
    setError('');
    try {
      const activeSession = sessions.find((session) => session.id === chatId);
      if (chatId && messages.length === 0 && activeSession?.message_count === 0) {
        return;
      }
      const existingEmpty = sessions.find((session) => session.message_count === 0);
      if (existingEmpty) {
        await loadChat(existingEmpty.id);
        return;
      }
      await createChat();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to create a new chat.');
    } finally {
      isCreatingChatRef.current = false;
      setIsCreatingChat(false);
    }
  }

  useEffect(() => {
    void fetch('/api/rag/status')
      .then(async (response) => response.ok ? await response.json() as RagStatus : {})
      .then(setStatus)
      .catch(() => setStatus({}));
    void loadChats()
      .then(async (chats) => {
        if (chats.length > 0) await loadChat(chats[0].id);
        else await createChat();
      })
      .catch(() => setError('Unable to load RAG chats.'));
  }, []);

  useEffect(() => {
    const area = messageAreaRef.current;
    if (area) {
      window.requestAnimationFrame(() => {
        area.scrollTo({ top: area.scrollHeight, behavior: 'smooth' });
      });
    }
  }, [messages, loading]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const prompt = message.trim();
    if (!prompt || loading) return;
    setLoading(true);
    setError('');
    setMessage('');
    let activeChatId = chatId;
    try {
      if (!activeChatId) activeChatId = await createChat(autoTitle(prompt));
      setMessages((current) => [
        ...current,
        { role: 'user', content: prompt },
        { role: 'assistant', content: '', sources: [] },
      ]);
      const response = await fetch(`/api/rag/chats/${activeChatId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: prompt }),
      });
      if (!response.ok) throw new Error(await apiError(response));
      if (!response.body) throw new Error('Streaming response unavailable.');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          const parsed = parseSseBlock(block);
          if (!parsed) continue;
          if (parsed.event === 'sources') {
            const sources = JSON.parse(parsed.data) as RagSource[];
            setMessages((current) => {
              const next = [...current];
              const last = next[next.length - 1];
              if (last?.role === 'assistant') next[next.length - 1] = { ...last, sources };
              return next;
            });
          }
          if (parsed.event === 'token') {
            const token = JSON.parse(parsed.data) as string;
            setMessages((current) => {
              const next = [...current];
              const last = next[next.length - 1];
              if (last?.role === 'assistant') {
                next[next.length - 1] = { ...last, content: last.content + token };
              }
              return next;
            });
          }
        }
        if (done) break;
      }
      await loadChats();
    } catch (caught) {
      setMessages((current) => (
        current[current.length - 1]?.role === 'assistant' && current[current.length - 1]?.content === ''
          ? current.slice(0, -1)
          : current
      ));
      setError(caught instanceof Error ? caught.message : 'RAG request failed.');
    } finally {
      setLoading(false);
    }
  }

  async function deleteChat(id: string) {
    await fetch(`/api/rag/chats/${id}`, { method: 'DELETE' });
    const chats = await loadChats();
    if (chats.length > 0) await loadChat(chats[0].id);
    else await createChat();
  }

  const isThinking = loading
    && messages.length > 0
    && messages[messages.length - 1]?.role === 'assistant'
    && messages[messages.length - 1]?.content === '';

  return (
    <div className="mx-auto max-w-6xl">
      <header className="mb-5 flex items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">AI Assistant</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Ask questions about your notes. Answers are grounded in your knowledge base.
          </p>
        </div>
        <span className="shrink-0 rounded-full border bg-muted/30 px-2.5 py-1 text-xs text-muted-foreground">
          {status.mode === 'rag' ? 'Grounded RAG' : 'Loading...'}
        </span>
      </header>
      <div className="grid h-[calc(100vh-175px)] grid-cols-1 overflow-hidden rounded-xl border bg-background shadow-sm md:grid-cols-[250px_1fr]">
        <aside className="hidden border-r bg-muted/20 p-3 md:flex md:flex-col">
          <button
            type="button"
            onClick={() => void handleNewChat()}
            disabled={isCreatingChat}
            className="cursor-pointer transition-all duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 mb-3 flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            {isCreatingChat ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            New chat
          </button>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
            {sessions.map((session) => (
              <div key={session.id} className="group flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void loadChat(session.id)}
                  className={`cursor-pointer transition-all duration-150 active:scale-[0.98] min-w-0 flex-1 rounded-lg px-2.5 py-2 text-left text-sm ${
                    chatId === session.id
                      ? 'bg-primary/10 text-foreground'
                      : 'hover:bg-muted/70'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{session.title}</span>
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${session.title}`}
                  onClick={() => void deleteChat(session.id)}
                  className="cursor-pointer opacity-0 transition-all duration-150 hover:bg-destructive/10 hover:text-destructive active:scale-[0.97] group-hover:opacity-100 focus:opacity-100 rounded-md p-2 text-muted-foreground"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        </aside>
        <div className="flex min-h-0 flex-col">
          <div ref={messageAreaRef} className="flex-1 overflow-y-auto p-5 md:p-7">
            {messages.length === 0 && (
              <div className="mx-auto mt-16 max-w-md text-center">
                <Bot className="mx-auto mb-3 h-8 w-8 text-primary" />
                <p className="text-sm text-muted-foreground">
                  Ask a question about your notes. Answers use your own Lakebase knowledge base.
                </p>
              </div>
            )}
            <div className="space-y-5">
              {messages.map((chatMessage, index) => (
                <div
                  key={`${chatMessage.role}-${index}`}
                  className={`flex items-end gap-3 ${chatMessage.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  {chatMessage.role === 'assistant' && (
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border bg-background">
                      <Bot className="h-4 w-4" />
                    </span>
                  )}
                  <div
                    className={`w-fit max-w-[82%] rounded-2xl px-4 py-3 text-sm leading-6 ${
                      chatMessage.role === 'user'
                        ? 'rounded-br-md bg-primary text-primary-foreground'
                        : 'rounded-bl-md border bg-muted/20'
                    }`}
                  >
                    {isThinking && index === messages.length - 1 ? (
                      <div className="flex items-center gap-1.5 text-muted-foreground" aria-label="Thinking">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current [animation-delay:150ms]" />
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current [animation-delay:300ms]" />
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap">{chatMessage.content}</p>
                    )}
                    {chatMessage.sources && chatMessage.sources.length > 0 && (
                      <div className="mt-3 border-t pt-3">
                        <p className="mb-2 text-xs font-medium text-muted-foreground">Sources:</p>
                        <div className="flex flex-wrap gap-2">
                          {chatMessage.sources.map((source) => source.noteId ? (
                            <Link
                              key={source.chunkId}
                              to={`/notes/${source.noteId}`}
                              className="cursor-pointer rounded-full border bg-background px-2.5 py-1 text-xs font-medium transition-all duration-150 hover:border-primary/50 hover:bg-primary/10 active:scale-[0.97]"
                            >
                              {source.title} (Note {source.noteId})
                            </Link>
                          ) : source.uri ? (
                            <a
                              key={source.chunkId}
                              href={source.uri}
                              className="cursor-pointer rounded-full border bg-background px-2.5 py-1 text-xs font-medium transition-all duration-150 hover:border-primary/50 hover:bg-primary/10 active:scale-[0.97]"
                            >
                              {source.title}
                            </a>
                          ) : null)}
                        </div>
                      </div>
                    )}
                  </div>
                  {chatMessage.role === 'user' && (
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <UserRound className="h-4 w-4" />
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
          <div className="border-t bg-background p-3 md:p-4">
            {error && (
              <div role="alert" className="mb-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {error}
              </div>
            )}
            <form onSubmit={(event) => void submit(event)} className="flex gap-2">
              <input
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="Ask about your notes..."
                className="flex-1 rounded-lg border bg-background px-3 py-2.5 text-sm outline-none transition-all duration-150 focus:border-primary/60 focus:ring-2 focus:ring-primary/10"
              />
              <button
                type="submit"
                aria-label="Send message"
                disabled={loading || !message.trim()}
                className="cursor-pointer transition-all duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 flex h-10 w-10 items-center justify-center rounded-lg bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {loading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </button>
            </form>
            <p className="mt-2 text-center text-[11px] text-muted-foreground">
              AI-generated from your data — review results before relying on them.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
