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

  it('throws when Plex fails, rather than reporting an empty watchlist', async () => {
    const api = makeApi();
    // getWatchlist() swallows its errors and returns an empty page flagged failed.
    // Returning [] here would make a Plex outage look like "not on the watchlist",
    // so the caller would skip the removal and then mark the media DELETED — which
    // the sync treats as eligible to re-request. Observed live as a Plex 504.
    const getWatchlist = vi.fn(async ({ offset = 0, size = 50 } = {}) => ({
      offset,
      size,
      totalSize: 0,
      items: [],
      failed: true,
    })) as unknown as PlexTvAPI['getWatchlist'];
    vi.spyOn(api, 'getWatchlist').mockImplementation(getWatchlist);

    await expect(api.getAllWatchlistItems()).rejects.toThrow(
      /Failed to read the Plex watchlist/
    );
  });

  it('throws if a later page fails, so a partial list is never returned', async () => {
    const api = makeApi();
    const { getWatchlist } = fakeWatchlist(237);
    let call = 0;
    vi.spyOn(api, 'getWatchlist').mockImplementation((async (opts) => {
      call++;
      if (call === 3) {
        return { offset: 100, size: 50, totalSize: 237, items: [], failed: true };
      }
      return getWatchlist(opts);
    }) as unknown as PlexTvAPI['getWatchlist']);

    await expect(api.getAllWatchlistItems()).rejects.toThrow(
      /Failed to read the Plex watchlist at offset 100/
    );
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
