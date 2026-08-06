import PlexTvAPI from '@server/api/plextv';
import RadarrAPI from '@server/api/servarr/radarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import TautulliAPI from '@server/api/tautulli';
import TheMovieDb from '@server/api/themoviedb';
import { MediaStatus, MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import Season from '@server/entity/Season';
import { User } from '@server/entity/User';
import type {
  MediaResultsResponse,
  MediaWatchDataResponse,
} from '@server/interfaces/api/mediaInterfaces';
import { Permission } from '@server/lib/permissions';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { isAuthenticated } from '@server/middleware/auth';
import { Router } from 'express';
import type { FindOneOptions } from 'typeorm';
import { EntityNotFoundError, In, IsNull, Not } from 'typeorm';

const mediaRoutes = Router();

mediaRoutes.get('/', async (req, res, next) => {
  const mediaRepository = getRepository(Media);

  const pageSize = Math.min(Number(req.query.take) || 20, 1000);
  const skip = req.query.skip ? Number(req.query.skip) : 0;

  let statusFilter = undefined;

  switch (req.query.filter) {
    case 'available':
      statusFilter = MediaStatus.AVAILABLE;
      break;
    case 'partial':
      statusFilter = MediaStatus.PARTIALLY_AVAILABLE;
      break;
    case 'allavailable':
      statusFilter = In([
        MediaStatus.AVAILABLE,
        MediaStatus.PARTIALLY_AVAILABLE,
      ]);
      break;
    case 'processing':
      statusFilter = MediaStatus.PROCESSING;
      break;
    case 'pending':
      statusFilter = MediaStatus.PENDING;
      break;
  }

  let sortFilter: FindOneOptions<Media>['order'] = {
    id: 'DESC',
  };

  switch (req.query.sort) {
    case 'modified':
      sortFilter = {
        updatedAt: 'DESC',
      };
      break;
    case 'mediaAdded':
      sortFilter = {
        mediaAddedAt: 'DESC',
      };
  }

  let whereClause: FindOneOptions<Media>['where'];
  if (statusFilter || req.query.sort === 'mediaAdded') {
    whereClause = {};
    if (statusFilter) whereClause.status = statusFilter;
    if (req.query.sort === 'mediaAdded')
      whereClause.mediaAddedAt = Not(IsNull());
  }

  try {
    const [media, mediaCount] = await mediaRepository.findAndCount({
      order: sortFilter,
      where: whereClause,
      take: pageSize,
      skip,
    });
    return res.status(200).json({
      pageInfo: {
        pages: Math.ceil(mediaCount / pageSize),
        pageSize,
        results: mediaCount,
        page: Math.ceil(skip / pageSize) + 1,
      },
      results: media,
    } as MediaResultsResponse);
  } catch (e) {
    next({ status: 500, message: e.message });
  }
});

mediaRoutes.post<
  {
    id: string;
    status: 'available' | 'partial' | 'processing' | 'pending' | 'unknown';
  },
  Media
>(
  '/:id/:status',
  isAuthenticated(Permission.MANAGE_REQUESTS),
  async (req, res, next) => {
    const mediaRepository = getRepository(Media);
    const seasonRepository = getRepository(Season);

    const media = await mediaRepository.findOne({
      where: { id: Number(req.params.id) },
    });

    if (!media) {
      return next({ status: 404, message: 'Media does not exist.' });
    }

    const is4k = String(req.body.is4k) === 'true';

    switch (req.params.status) {
      case 'available':
        media[is4k ? 'status4k' : 'status'] = MediaStatus.AVAILABLE;

        if (media.mediaType === MediaType.TV) {
          const expectedSeasons = req.body.seasons ?? [];

          for (const expectedSeason of expectedSeasons) {
            let season = media.seasons.find(
              (s) => s.seasonNumber === expectedSeason?.seasonNumber
            );

            if (!season) {
              // Create the season if it doesn't exist
              season = seasonRepository.create({
                seasonNumber: expectedSeason?.seasonNumber,
              });
              media.seasons.push(season);
            }

            season[is4k ? 'status4k' : 'status'] = MediaStatus.AVAILABLE;
          }
        }
        break;
      case 'partial':
        if (media.mediaType === MediaType.MOVIE) {
          return next({
            status: 400,
            message: 'Only series can be set to be partially available',
          });
        }
        media[is4k ? 'status4k' : 'status'] = MediaStatus.PARTIALLY_AVAILABLE;
        break;
      case 'processing':
        media[is4k ? 'status4k' : 'status'] = MediaStatus.PROCESSING;
        break;
      case 'pending':
        media[is4k ? 'status4k' : 'status'] = MediaStatus.PENDING;
        break;
      case 'unknown':
        media[is4k ? 'status4k' : 'status'] = MediaStatus.UNKNOWN;
    }

    await mediaRepository.save(media);

    return res.status(200).json(media);
  }
);

mediaRoutes.delete(
  '/:id',
  isAuthenticated(Permission.MANAGE_REQUESTS),
  async (req, res, next) => {
    try {
      const mediaRepository = getRepository(Media);

      const media = await mediaRepository.findOneOrFail({
        where: { id: Number(req.params.id) },
      });

      if (media.status === MediaStatus.BLOCKLISTED) {
        media.resetServiceData();
        await mediaRepository.save(media);
      } else {
        await mediaRepository.remove(media);
      }

      return res.status(204).send();
    } catch (e) {
      if (e instanceof EntityNotFoundError) {
        return res.status(204).send();
      }
      logger.error('Something went wrong deleting media', {
        label: 'Media',
        mediaId: req.params.id,
        message: e.message,
      });
      next({ status: 500, message: 'Failed to delete media' });
    }
  }
);

mediaRoutes.delete(
  '/:id/file',
  isAuthenticated(Permission.MANAGE_REQUESTS),
  async (req, res, next) => {
    try {
      const settings = getSettings();
      const mediaRepository = getRepository(Media);
      const media = await mediaRepository.findOneOrFail({
        where: { id: Number(req.params.id) },
      });

      const is4k = String(req.query.is4k) === 'true';
      const isMovie = media.mediaType === MediaType.MOVIE;

      let serviceSettings;
      if (isMovie) {
        serviceSettings = settings.radarr.find(
          (radarr) => radarr.isDefault && radarr.is4k === is4k
        );
      } else {
        serviceSettings = settings.sonarr.find(
          (sonarr) => sonarr.isDefault && sonarr.is4k === is4k
        );
      }

      const specificServiceId = is4k ? media.serviceId4k : media.serviceId;
      if (
        specificServiceId &&
        specificServiceId >= 0 &&
        serviceSettings?.id !== specificServiceId
      ) {
        if (isMovie) {
          serviceSettings = settings.radarr.find(
            (radarr) => radarr.id === specificServiceId
          );
        } else {
          serviceSettings = settings.sonarr.find(
            (sonarr) => sonarr.id === specificServiceId
          );
        }
      }

      if (!serviceSettings) {
        const arrName = `${is4k ? '4K ' : ''}${isMovie ? 'Radarr' : 'Sonarr'}`;
        logger.info(
          `There is no default ${arrName} server configured. Did you set any of your ${arrName} servers as default?`,
          {
            label: 'Media Request',
            mediaId: media.id,
          }
        );
        return next({
          status: 409,
          message: `No ${arrName} server configured to delete media files`,
        });
      }

      let service;
      if (isMovie) {
        service = new RadarrAPI({
          apiKey: serviceSettings?.apiKey,
          url: RadarrAPI.buildUrl(serviceSettings, '/api/v3'),
        });
      } else {
        service = new SonarrAPI({
          apiKey: serviceSettings?.apiKey,
          url: SonarrAPI.buildUrl(serviceSettings, '/api/v3'),
        });
      }

      const deleteFiles = serviceSettings.deleteFiles ?? false;

      // Try to remove from Radarr/Sonarr, but don't fail if it's already gone
      try {
        if (isMovie) {
          await (service as RadarrAPI).removeMovie(media.tmdbId, deleteFiles);
        } else {
          const tmdb = new TheMovieDb();
          const series = await tmdb.getTvShow({ tvId: media.tmdbId });
          const tvdbId = series.external_ids.tvdb_id ?? media.tvdbId;
          if (!tvdbId) {
            throw new Error('TVDB ID not found');
          }
          await (service as SonarrAPI).removeSeries(tvdbId, deleteFiles);
        }
      } catch (e) {
        logger.warn(
          `Could not remove from ${isMovie ? 'Radarr' : 'Sonarr'} (may already be gone): ${e.message}`,
          { label: 'Media', mediaId: media.id }
        );
      }

      // Try to remove from Plex watchlists so the sync doesn't re-create it
      try {
        const userRepository = getRepository(User);
        const users = await userRepository
          .createQueryBuilder('user')
          .addSelect('user.plexToken')
          .where("user.plexToken != ''")
          .getMany();

        for (const user of users) {
          if (!user.plexToken) continue;
          try {
            const plexTvApi = new PlexTvAPI(user.plexToken);
            // Must paginate: a single page misses anything past the first ~100
            // entries, and the media status set below makes the watchlist sync
            // eligible to re-request whatever we failed to remove.
            const watchlistItems = await plexTvApi.getAllWatchlistItems();
            const match = watchlistItems.find(
              (item) => item.tmdbId === media.tmdbId
            );
            if (match) {
              await plexTvApi.removeFromWatchlist(match.ratingKey);
              logger.info(
                `Removed "${match.title}" from Plex watchlist for user ${user.displayName}`,
                { label: 'Media' }
              );
            }
          } catch (e) {
            // Logged at error, not warn or debug: the default LOG_LEVEL is 'error',
            // so anything less severe is discarded — and this is the one failure
            // that makes a request come back on its own. Media status is about to
            // become DELETED, which the watchlist sync treats as eligible to
            // re-request, so a watchlist entry we failed to clear means the item
            // gets requested again and the arr re-downloads it.
            logger.error(
              'Failed to remove item from Plex watchlist; the watchlist sync may re-request it',
              {
                label: 'Media',
                mediaId: media.id,
                tmdbId: media.tmdbId,
                user: user.displayName,
                errorMessage: (e as Error).message,
              }
            );
          }
        }
      } catch (e) {
        // Deliberately does not fail the delete — the arr removal has already
        // happened by this point and re-running it is not idempotent from the
        // caller's perspective. But it must be visible: see the note above.
        logger.error('Could not clean up Plex watchlists', {
          label: 'Media',
          mediaId: media.id,
          errorMessage: (e as Error).message,
        });
      }

      media[is4k ? 'status4k' : 'status'] = MediaStatus.DELETED;
      media.resetServiceData(is4k);
      await mediaRepository.save(media);

      return res.status(204).send();
    } catch (e) {
      if (e instanceof EntityNotFoundError) {
        return next({ status: 404, message: 'Media not found' });
      }
      logger.error('Something went wrong deleting media file', {
        label: 'Media',
        mediaId: req.params.id,
        message: e.message,
      });
      next({ status: 500, message: 'Failed to delete media file' });
    }
  }
);

mediaRoutes.post(
  '/bulk-remove',
  isAuthenticated(Permission.MANAGE_REQUESTS),
  async (req, res, next) => {
    try {
      const { mediaIds } = req.body as { mediaIds: number[] };

      if (!Array.isArray(mediaIds) || mediaIds.length === 0) {
        return res
          .status(400)
          .json({ message: 'mediaIds must be a non-empty array' });
      }

      const settings = getSettings();
      const mediaRepository = getRepository(Media);
      const tmdb = new TheMovieDb();

      // Pre-fetch Plex watchlists for all users to remove items after deletion
      const userRepository = getRepository(User);
      const plexUsers = await userRepository
        .createQueryBuilder('user')
        .addSelect('user.plexToken')
        .where("user.plexToken != ''")
        .getMany();

      // Build tmdbId → { ratingKey, plexTvApi } map for quick lookup
      const watchlistMap = new Map<
        number,
        { ratingKey: string; api: PlexTvAPI }[]
      >();
      for (const user of plexUsers) {
        if (!user.plexToken) continue;
        try {
          const api = new PlexTvAPI(user.plexToken);
          // Must paginate — see the note in the single-item delete above.
          const watchlistItems = await api.getAllWatchlistItems();
          for (const item of watchlistItems) {
            const entries = watchlistMap.get(item.tmdbId) ?? [];
            entries.push({ ratingKey: item.ratingKey, api });
            watchlistMap.set(item.tmdbId, entries);
          }
        } catch (e) {
          // Silently swallowing this left the whole bulk removal unable to clear
          // any watchlist entry for this user, with no record of why. See the note
          // in the single-item delete: an uncleared entry means the sync
          // re-requests the item.
          logger.error(
            'Could not read Plex watchlist during bulk remove; entries for this user will not be cleared',
            {
              label: 'Media',
              user: user.displayName,
              errorMessage: (e as Error).message,
            }
          );
        }
      }

      let removed = 0;
      let failed = 0;
      const errors: string[] = [];

      for (const mediaId of mediaIds) {
        try {
          const media = await mediaRepository.findOneOrFail({
            where: { id: mediaId },
          });

          const isMovie = media.mediaType === MediaType.MOVIE;

          // Try to remove from Radarr/Sonarr for both standard and 4K
          for (const is4k of [false, true]) {
            const serviceId = is4k ? media.serviceId4k : media.serviceId;
            if (serviceId == null) continue;

            let serviceSettings;
            if (isMovie) {
              serviceSettings = settings.radarr.find((r) => r.id === serviceId);
            } else {
              serviceSettings = settings.sonarr.find((s) => s.id === serviceId);
            }

            if (!serviceSettings) continue;

            const deleteFiles = serviceSettings.deleteFiles ?? false;

            try {
              if (isMovie) {
                const radarrApi = new RadarrAPI({
                  apiKey: serviceSettings.apiKey,
                  url: RadarrAPI.buildUrl(serviceSettings, '/api/v3'),
                });
                await radarrApi.removeMovie(media.tmdbId, deleteFiles);
              } else {
                const sonarrApi = new SonarrAPI({
                  apiKey: serviceSettings.apiKey,
                  url: SonarrAPI.buildUrl(serviceSettings, '/api/v3'),
                });
                const series = await tmdb.getTvShow({ tvId: media.tmdbId });
                const tvdbId = series.external_ids.tvdb_id ?? media.tvdbId;
                if (tvdbId) {
                  await sonarrApi.removeSeries(tvdbId, deleteFiles);
                }
              }
            } catch (e) {
              // Service removal failed — log but continue with Seerr cleanup
              logger.warn(
                `Bulk remove: failed to remove media ${mediaId} from ${isMovie ? 'Radarr' : 'Sonarr'}: ${e.message}`,
                { label: 'Bulk Remove' }
              );
            }
          }

          // Remove from Plex watchlists so sync doesn't re-create it.
          //
          // Deliberately fails closed: a throw here reaches the outer catch, which
          // counts this item as failed and skips the mediaRepository.remove() below.
          // That is the safer outcome — unlike the single-item delete, bulk remove
          // deletes the media row outright, so an uncleared watchlist entry with no
          // media row left is guaranteed to be re-requested by the next sync.
          // Rethrown with context because "failed to process media 123" on its own
          // gives no hint that Plex was the problem.
          const watchlistEntries = watchlistMap.get(media.tmdbId);
          if (watchlistEntries) {
            for (const entry of watchlistEntries) {
              try {
                await entry.api.removeFromWatchlist(entry.ratingKey);
              } catch (e) {
                throw new Error(
                  `could not remove from Plex watchlist (ratingKey ${entry.ratingKey}), ` +
                    `so the media record was left in place to avoid it being re-requested: ` +
                    `${(e as Error).message}`,
                  { cause: e }
                );
              }
            }
          }

          // Delete the Seerr media record (cascades to requests)
          await mediaRepository.remove(media);
          removed++;
        } catch (e) {
          failed++;
          errors.push(`Media ${mediaId}: ${e.message}`);
          logger.warn(
            `Bulk remove: failed to process media ${mediaId}: ${e.message}`,
            {
              label: 'Bulk Remove',
            }
          );
        }
      }

      logger.info(
        `Bulk remove complete: ${removed} removed, ${failed} failed`,
        {
          label: 'Bulk Remove',
        }
      );

      return res.status(200).json({ removed, failed, errors });
    } catch (e) {
      logger.error('Error during bulk remove', {
        label: 'Bulk Remove',
        errorMessage: e.message,
      });
      next({ status: 500, message: 'Bulk remove failed.' });
    }
  }
);

mediaRoutes.get<{ id: string }, MediaWatchDataResponse>(
  '/:id/watch_data',
  isAuthenticated(Permission.ADMIN),
  async (req, res, next) => {
    const settings = getSettings().tautulli;

    if (!settings.hostname || !settings.port || !settings.apiKey) {
      return next({
        status: 404,
        message: 'Tautulli API not configured.',
      });
    }

    const media = await getRepository(Media).findOne({
      where: { id: Number(req.params.id) },
    });

    if (!media) {
      return next({ status: 404, message: 'Media does not exist.' });
    }

    try {
      const tautulli = new TautulliAPI(settings);
      const userRepository = getRepository(User);

      const response: MediaWatchDataResponse = {};

      if (media.ratingKey) {
        const watchStats = await tautulli.getMediaWatchStats(media.ratingKey);
        const watchUsers = await tautulli.getMediaWatchUsers(media.ratingKey);
        const plexIds = watchUsers.map((u) => u.user_id);
        if (!plexIds.length) plexIds.push(-1);

        const users = await userRepository
          .createQueryBuilder('user')
          .where('user.plexId IN (:...plexIds)', { plexIds })
          .getMany();

        const playCount =
          watchStats.find((i) => i.query_days == 0)?.total_plays ?? 0;

        const playCount7Days =
          watchStats.find((i) => i.query_days == 7)?.total_plays ?? 0;

        const playCount30Days =
          watchStats.find((i) => i.query_days == 30)?.total_plays ?? 0;

        response.data = {
          users: users,
          playCount,
          playCount7Days,
          playCount30Days,
        };
      }

      if (media.ratingKey4k) {
        const watchStats4k = await tautulli.getMediaWatchStats(
          media.ratingKey4k
        );
        const watchUsers4k = await tautulli.getMediaWatchUsers(
          media.ratingKey4k
        );
        const plexIds4k = watchUsers4k.map((u) => u.user_id);
        if (!plexIds4k.length) plexIds4k.push(-1);

        const users = await userRepository
          .createQueryBuilder('user')
          .where('user.plexId IN (:...plexIds)', { plexIds: plexIds4k })
          .getMany();

        const playCount =
          watchStats4k.find((i) => i.query_days == 0)?.total_plays ?? 0;

        const playCount7Days =
          watchStats4k.find((i) => i.query_days == 7)?.total_plays ?? 0;

        const playCount30Days =
          watchStats4k.find((i) => i.query_days == 30)?.total_plays ?? 0;

        response.data4k = {
          users,
          playCount,
          playCount7Days,
          playCount30Days,
        };
      }

      return res.status(200).json(response);
    } catch (e) {
      logger.error('Something went wrong fetching media watch data', {
        label: 'API',
        errorMessage: e.message,
        mediaId: req.params.id,
      });
      next({ status: 500, message: 'Failed to fetch watch data.' });
    }
  }
);

export default mediaRoutes;
