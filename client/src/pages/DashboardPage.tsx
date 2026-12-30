import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { NoteCard, type NoteCardNote } from '../components/NoteCard';

type Tag = {
  id: string | number;
  name: string;
  color?: string | null;
};

type TimeSummary = {
  total?: {
    total_seconds?: string | number;
  };
};

type LoadState =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'error'; message: string };

async function readJson<T>(response: Response, fallbackMessage: string): Promise<T> {
  if (!response.ok) {
    let message = fallbackMessage;
    try {
      const payload = await response.json() as { error?: string };
      if (payload.error) message = payload.error;
    } catch {
      // Keep the stable fallback response for non-JSON errors.
    }
    throw new Error(message);
  }
  return await response.json() as T;
}

async function loadAllNotes(): Promise<NoteCardNote[]> {
  const notes: NoteCardNote[] = [];
  const limit = 100;

  for (let offset = 0; ; offset += limit) {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
      sort: 'updatedAt',
      order: 'desc',
    });
    const response = await fetch(`/api/notes?${params}`);
    const page = await readJson<NoteCardNote[]>(response, 'Could not load notes');
    notes.push(...page);
    if (page.length < limit) break;
  }

  return notes;
}

function formatTotalTime(value: string | number | undefined): string {
  const seconds = Number(value ?? 0);
  if (!Number.isFinite(seconds) || seconds < 0) return 'Unavailable';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours}h ${minutes}m`;
}

export function DashboardPage() {
  const [notes, setNotes] = useState<NoteCardNote[]>([]);
  const [tagCount, setTagCount] = useState<number | null>(null);
  const [totalTime, setTotalTime] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<LoadState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;

    async function loadDashboard() {
      setLoadState({ status: 'loading' });
      setTagCount(null);
      setTotalTime(null);
      setNotes([]);

      try {
        const [nextNotes, tagResponse, timeResponse] = await Promise.all([
          loadAllNotes(),
          fetch('/api/tags'),
          fetch('/api/time/summary'),
        ]);
        const nextTags = await readJson<Tag[]>(tagResponse, 'Could not load tags');
        const nextTime = await readJson<TimeSummary>(timeResponse, 'Could not load time summary');

        if (cancelled) return;
        setNotes(nextNotes);
        setTagCount(nextTags.length);
        setTotalTime(formatTotalTime(nextTime.total?.total_seconds));
        setLoadState({ status: 'ready' });
      } catch (error) {
        if (cancelled) return;
        setLoadState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Could not load dashboard data',
        });
      }
    }

    void loadDashboard();
    return () => {
      cancelled = true;
    };
  }, []);

  const activeCount = notes.filter((note) => note.status !== 'archived').length;
  const archivedCount = notes.filter((note) => note.status === 'archived').length;
  const recentNotes = notes.slice(0, 6);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">Dashboard</h2>
        <Link to="/notes/new" className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground">New note</Link>
      </div>

      {loadState.status === 'error' && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">
          {loadState.message}
        </div>
      )}

      {loadState.status !== 'error' && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border p-4">
              <p className="text-sm text-muted-foreground">Active Notes</p>
              <p className="mt-1 text-2xl font-bold">
                {loadState.status === 'loading' ? '—' : activeCount}
              </p>
            </div>
            <div className="rounded-lg border p-4">
              <p className="text-sm text-muted-foreground">Archived</p>
              <p className="mt-1 text-2xl font-bold">
                {loadState.status === 'loading' ? '—' : archivedCount}
              </p>
            </div>
            <div className="rounded-lg border p-4">
              <p className="text-sm text-muted-foreground">Tags</p>
              <p className="mt-1 text-2xl font-bold">
                {loadState.status === 'loading' ? '—' : (tagCount ?? '—')}
              </p>
            </div>
            <div className="rounded-lg border p-4">
              <p className="text-sm text-muted-foreground">Total Time</p>
              <p className="mt-1 text-2xl font-bold">
                {loadState.status === 'loading' ? '—' : (totalTime ?? '—')}
              </p>
            </div>
          </div>

          <section className="space-y-3">
            <h3 className="text-lg font-semibold">Recent Notes</h3>
            {loadState.status === 'loading' ? (
              <p className="text-sm text-muted-foreground">Loading recent notes...</p>
            ) : recentNotes.length > 0 ? (
              <div className="grid gap-4 md:grid-cols-2">
                {recentNotes.map((note) => <NoteCard key={note.id} note={note} />)}
              </div>
            ) : (
              <div className="rounded-lg border p-6 text-sm text-muted-foreground">
                No notes yet. Create one to get started.
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
