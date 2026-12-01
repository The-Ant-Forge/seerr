import type { PlexDevice } from '@server/interfaces/api/plexInterfaces';
import cacheManager from '@server/lib/cache';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { randomUUID } from 'node:crypto';
import xml2js from 'xml2js';
import ExternalAPI from './externalapi';

interface PlexAccountResponse {
  user: PlexUser;
}

interface PlexUser {
  id: number;
  uuid: string;
  email: string;
  joined_at: string;
  username: string;
  title: string;
  thumb: string;
  hasPassword: boolean;
  authToken: string;
  subscription: {
    active: boolean;
    status: string;
    plan: string;
    features: string[];
  };
  roles: {
    roles: string[];
  };
  entitlements: string[];
}

// JSON response from /api/v2/resources
interface PlexTvResourceConnection {
  protocol: string;
  address: string;
  port: number;
  uri: string;
  local: boolean;
}

interface PlexTvResource {
  name: string;
  product: string;
  productVersion: string;
  platform: string;
  platformVersion: string;
  device: string;
  clientIdentifier: string;
  createdAt: string;
  lastSeenAt: string;
  provides: string;
  owned: boolean;
  accessToken?: string;
  publicAddress?: string;
  httpsRequired?: boolean;
  synced?: boolean;
  relay?: boolean;
  dnsRebindingProtection?: boolean;
  natLoopbackSupported?: boolean;
  publicAddressMatches?: boolean;
  presence?: boolean;
  ownerId?: string;
  home?: boolean;
  sourceTitle?: string;
  connections: PlexTvResourceConnection[];
}

// JSON response from /api/users
interface PlexTvUserServer {
  id: string;
  serverId: string;
  machineIdentifier: string;
  name: string;
  lastSeenAt: string;
  numLibraries: string;
  owned: string;
}

export interface PlexTvUser {
  id: string;
  title: string;
  username: string;
  email: string;
  thumb: string;
  Server?: PlexTvUserServer[];
}

export interface UsersResponse {
  MediaContainer: {
    User: PlexTvUser[];
  };
}

interface WatchlistResponse {
  MediaContainer: {
    totalSize: number;
    Metadata?: {
      ratingKey: string;
    }[];
    Video?: {
      ratingKey: string;
    }[];
  };
}

function isWatchlistResponse(data: unknown): data is WatchlistResponse {
  if (
    typeof data !== 'object' ||
    data === null ||
    !('MediaContainer' in data)
  ) {
    return false;
  }

  const { MediaContainer: container } = data as WatchlistResponse;
  return (
    typeof container === 'object' &&
    container !== null &&
    !Array.isArray(container) &&
    typeof container.totalSize === 'number'
  );
}

type PlexMetadataItem = {
  ratingKey: string;
  type: 'movie' | 'show';
  title: string;
  Guid?: {
    id: `imdb://tt${number}` | `tmdb://${number}` | `tvdb://${number}`;
  }[];
};
interface MetadataResponse {
  MediaContainer?: {
    Metadata?: PlexMetadataItem[];
    Video?: PlexMetadataItem[];
  };
}

export interface PlexWatchlistItem {
  ratingKey: string;
  tmdbId: number;
  tvdbId?: number;
  type: 'movie' | 'show';
  title: string;
}

export interface PlexWatchlistCache {
  etag?: string;
  response: WatchlistResponse;
}

export const WATCHLIST_METADATA_CONCURRENCY = 5;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }

  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) {
        return;
      }

      results[index] = await fn(items[index]);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => worker())
  );

  return results;
}

class PlexTvAPI extends ExternalAPI {
  private authToken: string;

  constructor(authToken: string) {
    const settings = getSettings();

    super(
      'https://plex.tv',
      {},
      {
        headers: {
          'X-Plex-Token': authToken,
          'X-Plex-Client-Identifier': settings.clientId,
          'X-Plex-Product': 'Seerr',
          'X-Plex-Device-Name': 'Seerr',
          'X-Plex-Platform': 'Seerr',
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        nodeCache: cacheManager.getCache('plextv').data,
      }
    );

    this.authToken = authToken;
  }

  public async getDevices(): Promise<PlexDevice[]> {
    try {
      const response = await this.axios.get<PlexTvResource[]>(
        '/api/v2/resources',
        { params: { includeHttps: 1, includeRelay: 1 } }
      );

      return (response.data ?? []).map((resource) => ({
        name: resource.name,
        product: resource.product,
        productVersion: resource.productVersion,
        platform: resource.platform,
        platformVersion: resource.platformVersion,
        device: resource.device,
        clientIdentifier: resource.clientIdentifier,
        createdAt: new Date(resource.createdAt),
        lastSeenAt: new Date(resource.lastSeenAt),
        provides: resource.provides.split(','),
        owned: resource.owned,
        accessToken: resource.accessToken,
        publicAddress: resource.publicAddress,
        publicAddressMatches: resource.publicAddressMatches ?? false,
        httpsRequired: resource.httpsRequired ?? false,
        synced: resource.synced ?? false,
        relay: resource.relay ?? false,
        dnsRebindingProtection: resource.dnsRebindingProtection ?? false,
        natLoopbackSupported: resource.natLoopbackSupported ?? false,
        presence: resource.presence ?? false,
        ownerID: resource.ownerId,
        home: resource.home ?? false,
        sourceTitle: resource.sourceTitle,
        connection: resource.connections?.map((conn) => ({
          protocol: conn.protocol,
          address: conn.address,
          port: conn.port,
          uri: conn.uri,
          local: conn.local,
        })),
      }));
    } catch (e) {
      logger.error('Something went wrong getting the devices from plex.tv', {
        label: 'Plex.tv API',
        errorMessage: e.message,
      });
      throw new Error('Invalid auth token', { cause: e });
    }
  }

  public async getUser(): Promise<PlexUser> {
    try {
      const account = await this.axios.get<PlexAccountResponse>(
        '/users/account.json'
      );

      return account.data.user;
    } catch (e) {
      logger.error(
        `Something went wrong while getting the account from plex.tv: ${e.message}`,
        { label: 'Plex.tv API' }
      );
      throw new Error('Invalid auth token', { cause: e });
    }
  }

  public async checkUserAccess(userId: number): Promise<boolean> {
    const settings = getSettings();

    try {
      if (!settings.plex.machineId) {
        throw new Error('Plex is not configured!');
      }

      const usersResponse = await this.getUsers();

      const users = usersResponse.MediaContainer.User;

      const user = users.find((u) => parseInt(u.id) === userId);

      if (!user) {
        throw new Error(
          "This user does not exist on the main Plex account's shared list"
        );
      }

      return !!user.Server?.find(
        (server) => server.machineIdentifier === settings.plex.machineId
      );
    } catch (e) {
      logger.error(`Error checking user access: ${e.message}`);
      return false;
    }
  }

  public async getUsers(): Promise<UsersResponse> {
    // Plex /api/users always returns XML regardless of Accept header
    const response = await this.axios.get('/api/users', {
      headers: { Accept: 'application/xml' },
      transformResponse: (data: string) => data, // prevent axios JSON parse
    });

    const parsed = await xml2js.parseStringPromise(response.data, {
      explicitArray: false,
    });

    const container = parsed.MediaContainer;
    const rawUsers = container.User
      ? Array.isArray(container.User)
        ? container.User
        : [container.User]
      : [];

    return {
      MediaContainer: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        User: rawUsers.map(
          (u: any): PlexTvUser => ({
            id: u.$.id,
            title: u.$.title,
            username: u.$.username || u.$.title,
            email: u.$.email,
            thumb: u.$.thumb,
            Server: u.Server
              ? (Array.isArray(u.Server) ? u.Server : [u.Server]).map(
                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                  (s: any) => ({
                    id: s.$.id,
                    serverId: s.$.serverId,
                    machineIdentifier: s.$.machineIdentifier,
                    name: s.$.name,
                    lastSeenAt: s.$.lastSeenAt,
                    numLibraries: s.$.numLibraries,
                    owned: s.$.owned,
                  })
                )
              : undefined,
          })
        ),
      },
    };
  }

  private async fetchWatchlistItemMetadata(watchlistItem: {
    ratingKey: string;
  }): Promise<PlexWatchlistItem | null> {
    let detailedResponse: MetadataResponse;
    try {
      detailedResponse = await this.getRolling<MetadataResponse>(
        `/library/metadata/${watchlistItem.ratingKey}`,
        {
          baseURL: 'https://discover.provider.plex.tv',
        }
      );
    } catch (e) {
      if (e.response?.status === 404) {
        logger.warn(
          `Item with ratingKey ${watchlistItem.ratingKey} not found, it may have been removed from the server.`,
          { label: 'Plex.TV Metadata API' }
        );
        return null;
      }

      if (e.code === 'ETIMEDOUT' || e.code === 'ENETUNREACH') {
        logger.warn(
          `Failed to fetch metadata for ratingKey ${watchlistItem.ratingKey}`,
          {
            label: 'Plex.TV Metadata API',
            errorMessage: e.message,
          }
        );
        return null;
      }

      throw e;
    }

    const metadata =
      detailedResponse.MediaContainer?.Metadata?.[0] ??
      detailedResponse.MediaContainer?.Video?.[0];

    if (!metadata) {
      logger.warn(
        `Item with ratingKey ${watchlistItem.ratingKey} returned no metadata, skipping.`,
        { label: 'Plex.TV Metadata API' }
      );
      return null;
    }

    const tmdbString = metadata.Guid?.find((guid) =>
      guid.id.startsWith('tmdb')
    );
    const tvdbString = metadata.Guid?.find((guid) =>
      guid.id.startsWith('tvdb')
    );

    return {
      ratingKey: metadata.ratingKey,
      // This should always be set? But I guess it also cannot be?
      // We will filter out the 0's afterwards
      tmdbId: tmdbString ? Number(tmdbString.id.split('//')[1]) : 0,
      tvdbId: tvdbString ? Number(tvdbString.id.split('//')[1]) : undefined,
      title: metadata.title,
      type: metadata.type,
    };
  }

  public async getWatchlist({
    offset = 0,
    size = 20,
  }: { offset?: number; size?: number } = {}): Promise<{
    offset: number;
    size: number;
    totalSize: number;
    items: PlexWatchlistItem[];
    /**
     * Set when the request failed. This method deliberately swallows its errors and
     * returns an empty page, which makes a Plex outage indistinguishable from an
     * empty watchlist — callers that need to tell the difference must check this.
     */
    failed?: boolean;
  }> {
    const watchlistCache = cacheManager.getCache('plexwatchlist');
    let cachedWatchlist = watchlistCache.data.get<PlexWatchlistCache>(
      this.authToken
    );

    try {
      // Drop poisoned entries so we don't send If-None-Match for a body
      // without MediaContainer (which would 304 and keep failing).
      if (cachedWatchlist && !isWatchlistResponse(cachedWatchlist.response)) {
        watchlistCache.data.del(this.authToken);
        cachedWatchlist = undefined;
      }

      const response = await this.axios.get<WatchlistResponse>(
        '/library/sections/watchlist/all',
        {
          params: {
            'X-Plex-Container-Start': offset,
            'X-Plex-Container-Size': size,
          },
          headers: cachedWatchlist?.etag
            ? { 'If-None-Match': cachedWatchlist.etag }
            : undefined,
          baseURL: 'https://discover.provider.plex.tv',
          validateStatus: (status) => status < 400, // Allow HTTP 304 to return without error
        }
      );

      // If we don't recieve HTTP 304, the watchlist has been updated and we need to update the cache.
      if (
        response.status >= 200 &&
        response.status <= 299 &&
        isWatchlistResponse(response.data)
      ) {
        cachedWatchlist = {
          etag: response.headers.etag,
          response: response.data,
        };

        watchlistCache.data.set<PlexWatchlistCache>(
          this.authToken,
          cachedWatchlist
        );
      }

      const metadata = cachedWatchlist?.response.MediaContainer.Metadata;
      const video = cachedWatchlist?.response.MediaContainer.Video;
      const watchlistItems = Array.isArray(metadata)
        ? metadata
        : Array.isArray(video)
          ? video
          : [];

      const watchlistDetails = await mapWithConcurrency(
        watchlistItems,
        WATCHLIST_METADATA_CONCURRENCY,
        (watchlistItem) => this.fetchWatchlistItemMetadata(watchlistItem)
      );

      const filteredList = watchlistDetails.filter(
        (detail) => detail?.tmdbId
      ) as PlexWatchlistItem[];

      return {
        offset,
        size,
        totalSize: cachedWatchlist?.response.MediaContainer.totalSize ?? 0,
        items: filteredList,
      };
    } catch (e) {
      logger.error('Failed to retrieve watchlist items', {
        label: 'Plex.TV Metadata API',
        errorMessage: e.message,
      });
      return {
        offset,
        size,
        totalSize: 0,
        items: [],
        failed: true,
      };
    }
  }

  /**
   * Every item on the watchlist, following pagination.
   *
   * Plex caps `X-Plex-Container-Size` (it rejects anything above ~120), so a single
   * `getWatchlist()` call silently truncates. Any caller that needs to *find* a
   * specific entry — rather than render one page of them — must paginate, otherwise
   * it reports "not on the watchlist" for anything past the first page.
   *
   * Prefer this over `getWatchlist()` unless you are deliberately serving one page
   * to the UI (see routes/discover.ts and routes/user/index.ts).
   */
  public async getAllWatchlistItems(): Promise<PlexWatchlistItem[]> {
    const pageSize = 50;
    const items: PlexWatchlistItem[] = [];
    let offset = 0;
    // No initialiser: the do-while body always runs and assigns this before the
    // condition reads it, so a starting value would be dead.
    let totalSize: number;

    do {
      const response = await this.getWatchlist({ size: pageSize, offset });

      // Must throw rather than return a short list. getWatchlist() swallows its
      // errors and returns an empty page, so a Plex outage looks exactly like an
      // empty watchlist — and the callers that remove entries would conclude the
      // item simply is not on the watchlist, skip it, and then mark the media
      // DELETED, which the sync treats as eligible to re-request. Silently
      // returning fewer items than exist is the worse failure here.
      if (response.failed) {
        throw new Error(
          `Failed to read the Plex watchlist at offset ${offset}; refusing to ` +
            `report a partial list`
        );
      }

      items.push(...response.items);
      totalSize = response.totalSize;
      offset += pageSize;

      // A genuinely empty page ends pagination.
      if (response.items.length === 0) {
        break;
      }
    } while (offset < totalSize);

    return items;
  }

  public async removeFromWatchlist(ratingKey: string): Promise<boolean> {
    try {
      await this.axios.put('/actions/removeFromWatchlist', undefined, {
        params: { ratingKey },
        baseURL: 'https://discover.provider.plex.tv',
      });

      // Invalidate watchlist cache so the next sync sees the removal
      const watchlistCache = cacheManager.getCache('plexwatchlist');
      watchlistCache.data.del(this.authToken);

      return true;
    } catch (e) {
      logger.warn(
        `Failed to remove ratingKey ${ratingKey} from Plex watchlist`,
        {
          label: 'Plex.TV API',
          errorMessage: (e as Error).message,
        }
      );
      return false;
    }
  }

  public async pingToken() {
    try {
      const response = await this.axios.get('/api/v2/ping', {
        headers: {
          'X-Plex-Client-Identifier': randomUUID(),
        },
      });
      if (!response?.data?.pong) {
        throw new Error('No pong response');
      }
    } catch (e) {
      logger.error('Failed to ping token', {
        label: 'Plex Refresh Token',
        errorMessage: e.message,
      });
    }
  }
}

export default PlexTvAPI;
