import PlexTvAPI from '@server/api/plextv';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({
    main: { applicationTitle: 'Seerr' },
    plex: { name: 'Plex', machineId: 'machine', ip: '', port: 32400 },
  }),
}));

vi.mock('@server/lib/cache', () => ({
  default: { getCache: () => ({ data: { get: () => undefined, set: () => undefined } }) },
}));

vi.mock('@server/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

type WatchlistPage = Awaited<ReturnType<PlexTvAPI['getWatchlist']>>;

/**
 * Builds a fake paginated watchlist of `total` items and returns a getWatchlist
 * stub that honours offset/size the way Plex does.
 */
function fakeWatchlist(total: number) {
  const all = Array.from({ length: total }, (_, i) => ({
    ratingKey: `rk-${i}`,
    tmdbId: 1000 + i,
    title: `Item ${i}`,
    type: 'movie',
  }));

  const calls: { offset: number; size: number }[] = [];

  const getWatchlist = vi.fn(
    async ({ offset = 0, size = 20 } = {}): Promise<WatchlistPage> => {
      calls.push({ offset, size });
      return {
        offset,
        size,
        totalSize: total,
        items: all.slice(offset, offset + size),
      } as WatchlistPage;
    }
  );

  return { all, calls, getWatchlist };
}

describe('PlexTvAPI.getAllWatchlistItems', () => {
  const makeApi = () => new PlexTvAPI('fake-token');

  it('returns every item when the watchlist spans multiple pages', async () => {
    const api = makeApi();
    const { all, getWatchlist } = fakeWatchlist(237);
    vi.spyOn(api, 'getWatchlist').mockImplementation(getWatchlist);

    const items = await api.getAllWatchlistItems();

    expect(items).toHaveLength(237);
    expect(items.map((i) => i.tmdbId)).toEqual(all.map((i) => i.tmdbId));
  });

  it('finds an entry beyond the first page — the bug this method exists for', async () => {
    const api = makeApi();
    const { getWatchlist } = fakeWatchlist(237);
    vi.spyOn(api, 'getWatchlist').mockImplementation(getWatchlist);

    const items = await api.getAllWatchlistItems();

    // item 150 sits past the old single-page fetch, so removal used to miss it
    expect(items.find((i) => i.tmdbId === 1150)).toBeDefined();
  });

  it('requests pages within the size Plex accepts (it rejects >120)', async () => {
    const api = makeApi();
    const { calls, getWatchlist } = fakeWatchlist(237);
    vi.spyOn(api, 'getWatchlist').mockImplementation(getWatchlist);

    await api.getAllWatchlistItems();

    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) expect(c.size).toBeLessThanOrEqual(120);
    expect(calls.map((c) => c.offset)).toEqual([0, 50, 100, 150, 200]);
  });

  it('handles an empty watchlist without looping', async () => {
    const api = makeApi();
    const { calls, getWatchlist } = fakeWatchlist(0);
    vi.spyOn(api, 'getWatchlist').mockImplementation(getWatchlist);

    expect(await api.getAllWatchlistItems()).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('stops instead of spinning when a page comes back empty', async () => {
    const api = makeApi();
    // getWatchlist() swallows its own errors and returns an empty page with
    // totalSize 0; a naive offset < totalSize loop would spin on a stale total.
    const getWatchlist = vi.fn(async ({ offset = 0, size = 50 } = {}) => ({
      offset,
      size,
      totalSize: 500, // claims plenty more
      items: [], // but returns nothing, as it does on failure
    })) as unknown as PlexTvAPI['getWatchlist'];
    vi.spyOn(api, 'getWatchlist').mockImplementation(getWatchlist);

    expect(await api.getAllWatchlistItems()).toEqual([]);
    expect(getWatchlist).toHaveBeenCalledTimes(1);
  });

  it('does not drop the final partial page', async () => {
    const api = makeApi();
    const { getWatchlist } = fakeWatchlist(101);
    vi.spyOn(api, 'getWatchlist').mockImplementation(getWatchlist);

    const items = await api.getAllWatchlistItems();

    expect(items).toHaveLength(101);
    expect(items[100].tmdbId).toBe(1100);
  });
});
