import { useEffect, useState } from 'react';

type Summary = {
  total?: { total_seconds?: string; active_count?: number };
  byNote?: Array<{ id: string; title: string; total_seconds: string }>;
};

export function TimeTrackingPage() {
  const [summary, setSummary] = useState<Summary>({});
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    const response = await fetch('/api/time/summary');
    setSummary(response.ok ? await response.json() : {});
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <h2 className="text-2xl font-bold">Time tracking</h2>
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-lg border p-4"><p className="text-sm text-muted-foreground">Tracked seconds</p><p className="text-2xl font-bold">{summary.total?.total_seconds ?? 0}</p></div>
            <div className="rounded-lg border p-4"><p className="text-sm text-muted-foreground">Active timers</p><p className="text-2xl font-bold">{summary.total?.active_count ?? 0}</p></div>
          </div>
          <div className="space-y-2">
            {summary.byNote?.map((item) => (
              <div key={item.id} className="flex justify-between rounded-md border p-3">
                <span>{item.title}</span>
                <span className="text-sm text-muted-foreground">{item.total_seconds} seconds</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
