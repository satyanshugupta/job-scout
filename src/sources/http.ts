export type GetJson = (url: string) => Promise<unknown>;

export const getJson: GetJson = async (url) => {
  const res = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'job-scout/0.1 (personal job search)' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
};

export const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
