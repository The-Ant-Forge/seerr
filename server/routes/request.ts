import RadarrAPI from '@server/api/servarr/radarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import {
  BlocklistedMediaError,
  DuplicateMediaRequestError,
  MediaRequest,
  NoSeasonsAvailableError,
  QuotaRestrictedError,
  RequestPermissionError,
} from '@server/entity/MediaRequest';
import SeasonRequest from '@server/entity/SeasonRequest';
import { User } from '@server/entity/User';
import type {
  MediaRequestBody,
  RequestResultsResponse,
} from '@server/interfaces/api/requestInterfaces';
import { Permission } from '@server/lib/permissions';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { isAuthenticated } from '@server/middleware/auth';
import requestLock, {
  mediaKey,
  mediaLock,
  requestKey,
  userKey,
} from '@server/utils/requestLock';
import { Router } from 'express';

const requestRoutes = Router();

requestRoutes.get<Record<string, unknown>, RequestResultsResponse>(
  '/',
  async (req, res, next) => {
    try {
      const pageSize = Math.min(Number(req.query.take) || 10, 1000);
      const skip = req.query.skip ? Number(req.query.skip) : 0;
      const requestedBy = req.query.requestedBy
        ? Number(req.query.requestedBy)
        : null;
      const mediaType = (req.query.mediaType as MediaType | 'all') || 'all';

      let statusFilter: MediaRequestStatus[];

      switch (req.query.filter) {
        case 'approved':
        case 'processing':
          statusFilter = [MediaRequestStatus.APPROVED];
          break;
        case 'pending':
          statusFilter = [MediaRequestStatus.PENDING];
          break;
        case 'unavailable':
          statusFilter = [
            MediaRequestStatus.PENDING,
            MediaRequestStatus.APPROVED,
          ];
          break;
        case 'failed':
          statusFilter = [MediaRequestStatus.FAILED];
          break;
        case 'available':
          statusFilter = [
            MediaRequestStatus.APPROVED,
            MediaRequestStatus.COMPLETED,
          ];
          break;
        case 'completed':
        case 'deleted':
          statusFilter = [MediaRequestStatus.COMPLETED];
          break;
        default:
          statusFilter = [
            MediaRequestStatus.PENDING,
            MediaRequestStatus.APPROVED,
            MediaRequestStatus.DECLINED,
            MediaRequestStatus.FAILED,
            MediaRequestStatus.COMPLETED,
          ];
      }

      let mediaStatusFilter: MediaStatus[];

      switch (req.query.filter) {
        case 'available':
          mediaStatusFilter = [MediaStatus.AVAILABLE];
          break;
        case 'processing':
        case 'unavailable':
          mediaStatusFilter = [
            MediaStatus.UNKNOWN,
            MediaStatus.PENDING,
            MediaStatus.PROCESSING,
            MediaStatus.PARTIALLY_AVAILABLE,
          ];
          break;
        case 'deleted':
          mediaStatusFilter = [MediaStatus.DELETED];
          break;
        default:
          mediaStatusFilter = [
            MediaStatus.UNKNOWN,
            MediaStatus.PENDING,
            MediaStatus.PROCESSING,
            MediaStatus.PARTIALLY_AVAILABLE,
            MediaStatus.AVAILABLE,
            MediaStatus.DELETED,
          ];
      }

      let sortFilter: string;
      let sortDirection: 'ASC' | 'DESC';

      switch (req.query.sort) {
        case 'modified':
          sortFilter = 'request.updatedAt';
          break;
        case 'added':
          sortFilter = 'request.createdAt';
          break;
        default:
          sortFilter = 'request.id';
      }

      switch (req.query.sortDirection) {
        case 'asc':
          sortDirection = 'ASC';
          break;
        default:
          sortDirection = 'DESC';
      }

      let query = getRepository(MediaRequest)
        .createQueryBuilder('request')
        .leftJoinAndSelect('request.media', 'media')
        .leftJoinAndSelect('request.seasons', 'seasons')
        .leftJoinAndSelect('request.modifiedBy', 'modifiedBy')
        .leftJoinAndSelect('request.requestedBy', 'requestedBy')
        .where('request.status IN (:...requestStatus)', {
          requestStatus: statusFilter,
        })
        .andWhere(
          '((request.is4k = false AND media.status IN (:...mediaStatus)) OR (request.is4k = true AND media.status4k IN (:...mediaStatus)))',
          {
            mediaStatus: mediaStatusFilter,
          }
        );

      if (
        !req.user?.hasPermission(
          [Permission.MANAGE_REQUESTS, Permission.REQUEST_VIEW],
          { type: 'or' }
        )
      ) {
        if (requestedBy && requestedBy !== req.user?.id) {
          return next({
            status: 403,
            message: "You do not have permission to view this user's requests.",
          });
        }

        query = query.andWhere('requestedBy.id = :id', {
          id: req.user?.id,
        });
      } else if (requestedBy) {
        query = query.andWhere('requestedBy.id = :id', {
          id: requestedBy,
        });
      }

      switch (mediaType) {
        case 'all':
          break;
        case 'movie':
          query = query.andWhere('request.type = :type', {
            type: MediaType.MOVIE,
          });
          break;
        case 'tv':
          query = query.andWhere('request.type = :type', {
            type: MediaType.TV,
          });
          break;
      }

      const [requests, requestCount] = await query
        .orderBy(sortFilter, sortDirection)
        .addOrderBy('request.id', sortDirection)
        .take(pageSize)
        .skip(skip)
        .getManyAndCount();

      const settings = getSettings();

      // get all quality profiles for every configured sonarr server
      const sonarrServers = await Promise.all(
        settings.sonarr.map(async (sonarrSetting) => {
          const sonarr = new SonarrAPI({
            apiKey: sonarrSetting.apiKey,
            url: SonarrAPI.buildUrl(sonarrSetting, '/api/v3'),
          });

          return {
            id: sonarrSetting.id,
            profiles: await sonarr.getProfiles().catch(() => undefined),
          };
        })
      );

      // get all quality profiles for every configured radarr server
      const radarrServers = await Promise.all(
        settings.radarr.map(async (radarrSetting) => {
          const radarr = new RadarrAPI({
            apiKey: radarrSetting.apiKey,
            url: RadarrAPI.buildUrl(radarrSetting, '/api/v3'),
          });

          return {
            id: radarrSetting.id,
            profiles: await radarr.getProfiles().catch(() => undefined),
          };
        })
      );

      // add profile names to the media requests, with undefined if not found
      let mappedRequests = requests.map((r) => {
        switch (r.type) {
          case MediaType.MOVIE: {
            const profileName = radarrServers
              .find((serverr) => serverr.id === r.serverId)
              ?.profiles?.find((profile) => profile.id === r.profileId)?.name;

            return {
              ...r,
              profileName,
            };
          }
          case MediaType.TV: {
            return {
              ...r,
              profileName: sonarrServers
                .find((serverr) => serverr.id === r.serverId)
                ?.profiles?.find((profile) => profile.id === r.profileId)?.name,
            };
          }
        }
      });

      // add canRemove prop if user has permission
      if (req.user?.hasPermission(Permission.MANAGE_REQUESTS)) {
        mappedRequests = mappedRequests.map((r) => {
          switch (r.type) {
            case MediaType.MOVIE: {
              return {
                ...r,
                // check if the radarr server for this request is configured
                canRemove: radarrServers.some(
                  (server) =>
                    server.id ===
                    (r.is4k ? r.media.serviceId4k : r.media.serviceId)
                ),
              };
            }
            case MediaType.TV: {
              return {
                ...r,
                // check if the sonarr server for this request is configured
                canRemove: sonarrServers.some(
                  (server) =>
                    server.id ===
                    (r.is4k ? r.media.serviceId4k : r.media.serviceId)
                ),
              };
            }
          }
        });
      }

      return res.status(200).json({
        pageInfo: {
          pages: Math.ceil(requestCount / pageSize),
          pageSize,
          results: requestCount,
          page: Math.ceil(skip / pageSize) + 1,
        },
        results: mappedRequests,
        serviceErrors: {
          radarr: radarrServers
            .filter((s) => !s.profiles)
            .map((s) => ({
              id: s.id,
              name:
                settings.radarr.find((r) => r.id === s.id)?.name ||
                `Radarr ${s.id}`,
            })),
          sonarr: sonarrServers
            .filter((s) => !s.profiles)
            .map((s) => ({
              id: s.id,
              name:
                settings.sonarr.find((r) => r.id === s.id)?.name ||
                `Sonarr ${s.id}`,
            })),
        },
      });
    } catch (e) {
      next({ status: 500, message: e.message });
    }
  }
);

requestRoutes.post<never, MediaRequest, MediaRequestBody>(
  '/',
  async (req, res, next) => {
    try {
      if (!req.user) {
        return next({
          status: 401,
          message: 'You must be logged in to request media.',
        });
      }
      const request = await MediaRequest.request(req.body, req.user);

      return res.status(201).json(request);
    } catch (error) {
      if (!(error instanceof Error)) {
        return;
      }

      switch (error.constructor) {
        case RequestPermissionError:
        case QuotaRestrictedError:
          return next({ status: 403, message: error.message });
        case DuplicateMediaRequestError:
          return next({ status: 409, message: error.message });
        case NoSeasonsAvailableError:
          return next({ status: 202, message: error.message });
        case BlocklistedMediaError:
          return next({ status: 403, message: error.message });
        default:
          return next({ status: 500, message: error.message });
      }
    }
  }
);

requestRoutes.get('/count', async (_req, res, next) => {
  const requestRepository = getRepository(MediaRequest);

  try {
    const counts = await requestRepository
      .createQueryBuilder('request')
      .innerJoin('request.media', 'media')
      .select('COUNT(*)', 'total')
      .addSelect(
        `SUM(CASE WHEN request.type = :movieType THEN 1 ELSE 0 END)`,
        'movie'
      )
      .addSelect(
        `SUM(CASE WHEN request.type = :tvType THEN 1 ELSE 0 END)`,
        'tv'
      )
      .addSelect(
        `SUM(CASE WHEN request.status = :pending THEN 1 ELSE 0 END)`,
        'pending'
      )
      .addSelect(
        `SUM(CASE WHEN request.status = :approved THEN 1 ELSE 0 END)`,
        'approved'
      )
      .addSelect(
        `SUM(CASE WHEN request.status = :declined THEN 1 ELSE 0 END)`,
        'declined'
      )
      .addSelect(
        `SUM(CASE WHEN request.status = :approved AND ((request.is4k = false AND media.status != :available) OR (request.is4k = true AND media.status4k != :available)) THEN 1 ELSE 0 END)`,
        'processing'
      )
      .addSelect(
        `SUM(CASE WHEN request.status = :approved AND ((request.is4k = false AND media.status = :available) OR (request.is4k = true AND media.status4k = :available)) THEN 1 ELSE 0 END)`,
        'availableCount'
      )
      .addSelect(
        `SUM(CASE WHEN request.status = :completed THEN 1 ELSE 0 END)`,
        'completedCount'
      )
      .setParameters({
        movieType: MediaType.MOVIE,
        tvType: MediaType.TV,
        pending: MediaRequestStatus.PENDING,
        approved: MediaRequestStatus.APPROVED,
        declined: MediaRequestStatus.DECLINED,
        completed: MediaRequestStatus.COMPLETED,
        available: MediaStatus.AVAILABLE,
      })
      .getRawOne();

    return res.status(200).json({
      total: Number(counts.total),
      movie: Number(counts.movie),
      tv: Number(counts.tv),
      pending: Number(counts.pending),
      approved: Number(counts.approved),
      declined: Number(counts.declined),
      processing: Number(counts.processing),
      available: Number(counts.availableCount),
      completed: Number(counts.completedCount),
    });
  } catch (e) {
    logger.error('Something went wrong retrieving request counts', {
      label: 'API',
      errorMessage: e.message,
    });
    next({ status: 500, message: 'Unable to retrieve request counts.' });
  }
});

requestRoutes.get('/:requestId', async (req, res, next) => {
  const requestRepository = getRepository(MediaRequest);

  try {
    const request = await requestRepository.findOneOrFail({
      where: { id: Number(req.params.requestId) },
      relations: { requestedBy: true, modifiedBy: true },
    });

    if (
      request.requestedBy.id !== req.user?.id &&
      !req.user?.hasPermission(
        [Permission.MANAGE_REQUESTS, Permission.REQUEST_VIEW],
        { type: 'or' }
      )
    ) {
      return next({
        status: 403,
        message: 'You do not have permission to view this request.',
      });
    }

    return res.status(200).json(request);
  } catch (e) {
    logger.debug('Failed to retrieve request.', {
      label: 'API',
      errorMessage: e.message,
    });
    next({ status: 404, message: 'Request not found.' });
  }
});

requestRoutes.put<{ requestId: string }>(
  '/:requestId',
  async (req, res, next) => {
    const requestRepository = getRepository(MediaRequest);
    const userRepository = getRepository(User);
    const requestId = Number(req.params.requestId);
    try {
      // Ordering is request then owner here, user then media on create, so no cycle
      return await requestLock.dispatch(requestKey(requestId), async () => {
        const request = await requestRepository.findOne({
          where: {
            id: requestId,
          },
        });

        if (!request) {
          return next({ status: 404, message: 'Request not found.' });
        }

        if (
          (request.requestedBy.id !== req.user?.id ||
            (request.type !== MediaType.TV &&
              !req.user?.hasPermission(Permission.REQUEST_ADVANCED))) &&
          !req.user?.hasPermission(Permission.MANAGE_REQUESTS)
        ) {
          return next({
            status: 403,
            message: 'You do not have permission to modify this request.',
          });
        }

        if (request.status !== MediaRequestStatus.PENDING) {
          return next({
            status: 409,
            message: 'Only pending requests can be modified.',
          });
        }

        const previousOwnerId = request.requestedBy.id;
        let requestUser = request.requestedBy;

        if (
          req.body.userId &&
          req.body.userId !== request.requestedBy.id &&
          !req.user?.hasPermission([
            Permission.MANAGE_USERS,
            Permission.MANAGE_REQUESTS,
          ])
        ) {
          return next({
            status: 403,
            message: 'You do not have permission to modify the request user.',
          });
        } else if (req.body.userId) {
          requestUser = await userRepository.findOneOrFail({
            where: { id: req.body.userId },
          });
        }

        // Reassignment moves every season on the request onto the new owner's
        // quota, so it is charged in full rather than as a delta
        const ownerChanging = requestUser.id !== previousOwnerId;

        return requestLock.dispatch(userKey(requestUser.id), async () => {
          if (request.type === MediaType.MOVIE) {
            if (ownerChanging && !request.ignoreQuota) {
              const quotas = await requestUser.getQuota();

              if (quotas.movie.restricted) {
                return next({
                  status: 403,
                  message: 'Movie Quota exceeded.',
                });
              }
            }

            request.serverId = req.body.serverId;
            request.profileId = req.body.profileId;
            request.rootFolder = req.body.rootFolder;
            request.tags = req.body.tags;
            request.requestedBy = requestUser as User;

            await requestRepository.save(request);
          } else if (request.type === MediaType.TV) {
            const mediaRepository = getRepository(Media);
            if (
              req.user?.hasPermission(
                [Permission.MANAGE_REQUESTS, Permission.REQUEST_ADVANCED],
                { type: 'or' }
              )
            ) {
              request.serverId = req.body.serverId;
              request.profileId = req.body.profileId;
              request.rootFolder = req.body.rootFolder;
              request.languageProfileId = req.body.languageProfileId;
              request.tags = req.body.tags;
            }
            request.requestedBy = requestUser as User;

            const requestedSeasons = req.body.seasons as number[] | undefined;

            if (!requestedSeasons || requestedSeasons.length === 0) {
              return next({
                status: 400,
                message:
                  'Missing seasons. If you want to cancel a series request, use the DELETE method.',
              });
            }

            // Same key as create, so an edit cannot claim a season that a new
            // request is taking at the same moment
            return mediaLock.dispatch(
              mediaKey(MediaType.TV, request.media.tmdbId),
              async () => {
                // Get existing media so we can work with all the requests
                const media = await mediaRepository.findOneOrFail({
                  where: {
                    tmdbId: request.media.tmdbId,
                    mediaType: MediaType.TV,
                  },
                  relations: { requests: true },
                });

                // Get all requested seasons that are not part of this request we are editing
                const existingSeasons = media.requests
                  .filter(
                    (r) =>
                      r.is4k === request.is4k &&
                      r.id !== request.id &&
                      r.status !== MediaRequestStatus.DECLINED &&
                      r.status !== MediaRequestStatus.COMPLETED
                  )
                  .reduce((seasons, r) => {
                    const combinedSeasons = r.seasons.map(
                      (season) => season.seasonNumber
                    );

                    return [...seasons, ...combinedSeasons];
                  }, [] as number[]);

                const currentSeasons = request.seasons.map(
                  (s) => s.seasonNumber
                );

                // Seasons the media already covers cannot be requested again, while
                // the ones this request holds stay on it
                const coveredSeasons = (media.seasons ?? [])
                  .filter(
                    (season) =>
                      season[request.is4k ? 'status4k' : 'status'] !==
                        MediaStatus.UNKNOWN &&
                      season[request.is4k ? 'status4k' : 'status'] !==
                        MediaStatus.DELETED
                  )
                  .map((season) => season.seasonNumber)
                  .filter((sn) => !currentSeasons.includes(sn));

                const filteredSeasons = requestedSeasons.filter(
                  (rs) => !existingSeasons.includes(rs)
                );

                const keptSeasons = filteredSeasons.filter((sn) =>
                  currentSeasons.includes(sn)
                );

                const newSeasons = filteredSeasons.filter(
                  (sn) =>
                    !currentSeasons.includes(sn) && !coveredSeasons.includes(sn)
                );

                const resultingSeasonCount =
                  keptSeasons.length + newSeasons.length;

                if (resultingSeasonCount === 0) {
                  return next({
                    status: 202,
                    message: 'No seasons available to request',
                  });
                }

                if (!request.ignoreQuota) {
                  const quotas = await requestUser.getQuota();

                  // Only the seasons getQuota already counted for this owner are
                  // paid for, so the edit is charged for everything it left out
                  const quotaWindowStart = new Date();
                  if (quotas.tv.days) {
                    quotaWindowStart.setDate(
                      quotaWindowStart.getDate() - quotas.tv.days
                    );
                  }

                  const countedAlready =
                    !ownerChanging &&
                    (!quotas.tv.days || request.createdAt > quotaWindowStart);

                  const priorSeasonCount = countedAlready
                    ? request.seasons.length
                    : 0;
                  const requiredSeasons =
                    resultingSeasonCount - priorSeasonCount;

                  if (
                    quotas.tv.limit &&
                    requiredSeasons > (quotas.tv.remaining ?? 0)
                  ) {
                    return next({
                      status: 403,
                      message: 'Series Quota exceeded.',
                    });
                  }
                }

                request.seasons = request.seasons.filter((rs) =>
                  keptSeasons.includes(rs.seasonNumber)
                );

                if (newSeasons.length > 0) {
                  logger.debug('Adding new seasons to request', {
                    label: 'Media Request',
                    newSeasons,
                  });
                  request.seasons.push(
                    ...newSeasons.map(
                      (ns) =>
                        new SeasonRequest({
                          seasonNumber: ns,
                          status: MediaRequestStatus.PENDING,
                        })
                    )
                  );
                }

                await requestRepository.save(request);

                return res.status(200).json(request);
              }
            );
          }

          return res.status(200).json(request);
        });
      });
    } catch (e) {
      next({ status: 500, message: e.message });
    }
  }
);

requestRoutes.delete('/:requestId', async (req, res, next) => {
  const requestRepository = getRepository(MediaRequest);
  const requestId = Number(req.params.requestId);

  try {
    return await requestLock.dispatch(requestKey(requestId), async () => {
      const request = await requestRepository.findOneOrFail({
        where: { id: requestId },
        relations: { requestedBy: true, modifiedBy: true },
      });

      if (
        !req.user?.hasPermission(Permission.MANAGE_REQUESTS) &&
        (request.requestedBy.id !== req.user?.id ||
          request.status !== MediaRequestStatus.PENDING)
      ) {
        return next({
          status: 403,
          message: 'You do not have permission to delete this request.',
        });
      }

      await requestRepository.remove(request);

      return res.status(204).send();
    });
  } catch (e) {
    logger.error('Something went wrong deleting a request.', {
      label: 'API',
      errorMessage: e.message,
    });
    next({ status: 404, message: 'Request not found.' });
  }
});

requestRoutes.post<{
  requestId: string;
}>(
  '/:requestId/retry',
  isAuthenticated(Permission.MANAGE_REQUESTS),
  async (req, res, next) => {
    const requestRepository = getRepository(MediaRequest);
    const requestId = Number(req.params.requestId);

    try {
      return await requestLock.dispatch(requestKey(requestId), async () => {
        const request = await requestRepository.findOneOrFail({
          where: { id: requestId },
          relations: { requestedBy: true, modifiedBy: true },
        });

        if (request.status !== MediaRequestStatus.FAILED) {
          return next({
            status: 409,
            message: 'Only failed requests can be retried.',
          });
        }

        // this also triggers updating the parent media's status & sending to *arr
        request.status = MediaRequestStatus.APPROVED;
        request.modifiedBy = req.user;
        await requestRepository.save(request);

        return res.status(200).json(request);
      });
    } catch (e) {
      logger.error('Error processing request retry', {
        label: 'Media Request',
        message: e.message,
      });
      next({ status: 404, message: 'Request not found.' });
    }
  }
);

requestRoutes.post<{
  requestId: string;
  status: 'approve' | 'decline';
}>(
  '/:requestId/:status',
  isAuthenticated(Permission.MANAGE_REQUESTS),
  async (req, res, next) => {
    const requestRepository = getRepository(MediaRequest);
    const requestId = Number(req.params.requestId);

    try {
      return await requestLock.dispatch(requestKey(requestId), async () => {
        const request = await requestRepository.findOneOrFail({
          where: { id: requestId },
          relations: { requestedBy: true, modifiedBy: true },
        });

        let newStatus: MediaRequestStatus;

        switch (req.params.status) {
          case 'approve':
            newStatus = MediaRequestStatus.APPROVED;
            break;
          case 'decline':
            newStatus = MediaRequestStatus.DECLINED;
            break;
          default:
            return next({
              status: 400,
              message: 'Status must be approve or decline.',
            });
        }

        if (request.status !== MediaRequestStatus.PENDING) {
          return next({
            status: 409,
            message: 'Only pending requests can be approved or declined.',
          });
        }

        request.status = newStatus;
        request.modifiedBy = req.user;
        await requestRepository.save(request);

        return res.status(200).json(request);
      });
    } catch (e) {
      logger.error('Error processing request update', {
        label: 'Media Request',
        message: e.message,
      });
      next({ status: 404, message: 'Request not found.' });
    }
  }
);

requestRoutes.post(
  '/resync',
  isAuthenticated(Permission.MANAGE_REQUESTS),
  async (_req, res, next) => {
    try {
      const settings = getSettings();
      const requestRepository = getRepository(MediaRequest);
      const mediaRepository = getRepository(Media);

      // Find approved, pending, AND failed requests with their media
      const requests = await requestRepository.find({
        where: [
          { status: MediaRequestStatus.APPROVED },
          { status: MediaRequestStatus.PENDING },
          { status: MediaRequestStatus.FAILED },
        ],
        relations: { media: true, requestedBy: true, modifiedBy: true },
      });

      let synced = 0;
      let failed = 0;
      let recovered = 0;

      const oneDayAgo = new Date();
      oneDayAgo.setDate(oneDayAgo.getDate() - 1);

      for (const request of requests) {
        const media = request.media;
        if (!media) continue;

        const is4k = request.is4k;
        const serviceId = is4k ? media.serviceId4k : media.serviceId;
        const externalId = is4k
          ? media.externalServiceId4k
          : media.externalServiceId;

        // FAILED requests — check if they've been re-added to Radarr/Sonarr
        if (request.status === MediaRequestStatus.FAILED) {
          if (serviceId != null && externalId != null) {
            let foundInService = false;
            try {
              if (media.mediaType === MediaType.MOVIE) {
                const server = settings.radarr.find((r) => r.id === serviceId);
                if (server) {
                  const radarrApi = new RadarrAPI({
                    apiKey: server.apiKey,
                    url: RadarrAPI.buildUrl(server, '/api/v3'),
                  });
                  await radarrApi.getMovie({ id: externalId });
                  foundInService = true;
                }
              } else {
                const server = settings.sonarr.find((s) => s.id === serviceId);
                if (server) {
                  const sonarrApi = new SonarrAPI({
                    apiKey: server.apiKey,
                    url: SonarrAPI.buildUrl(server, '/api/v3'),
                  });
                  await sonarrApi.getSeriesById(externalId);
                  foundInService = true;
                }
              }
            } catch {
              // Still not in service
            }

            if (foundInService) {
              request.status = MediaRequestStatus.APPROVED;
              await requestRepository.save(request);

              // Restore media status if it was reset
              const statusField = is4k ? 'status4k' : 'status';
              if (media[statusField] === MediaStatus.UNKNOWN) {
                media[statusField] = MediaStatus.PROCESSING;
                await mediaRepository.save(media);
              }

              recovered++;
              logger.info(
                `Resync: recovered request #${request.id} — ${media.mediaType} (TMDB ${media.tmdbId}) found in ${media.mediaType === MediaType.MOVIE ? 'Radarr' : 'Sonarr'}`,
                { label: 'Request Resync' }
              );
            }
          }
          continue;
        }

        // PENDING requests with no service tracking that are older than 1 day
        // are stuck — they were never sent to Radarr/Sonarr
        if (request.status === MediaRequestStatus.PENDING) {
          if (
            serviceId == null &&
            externalId == null &&
            request.createdAt < oneDayAgo
          ) {
            request.status = MediaRequestStatus.FAILED;
            await requestRepository.save(request);

            // Reset media status if no other active requests remain
            const otherActive = await requestRepository.count({
              where: [
                {
                  media: { id: media.id },
                  status: MediaRequestStatus.APPROVED,
                },
                {
                  media: { id: media.id },
                  status: MediaRequestStatus.PENDING,
                },
              ],
            });
            if (otherActive === 0) {
              const statusField = is4k ? 'status4k' : 'status';
              if (media[statusField] === MediaStatus.PENDING) {
                media[statusField] = MediaStatus.UNKNOWN;
                await mediaRepository.save(media);
              }
            }

            failed++;
            logger.warn(
              `Resync: marked request #${request.id} as failed — stuck in PENDING with no service tracking (${media.mediaType} TMDB ${media.tmdbId})`,
              { label: 'Request Resync' }
            );
          } else {
            synced++;
          }
          continue;
        }

        // APPROVED requests — check if still present in Radarr/Sonarr
        // No service tracking → orphaned (approved but never reached service)
        if (serviceId == null || externalId == null) {
          request.status = MediaRequestStatus.FAILED;
          await requestRepository.save(request);
          failed++;
          logger.warn(
            `Resync: marked request #${request.id} as failed — APPROVED but no service tracking (${media.mediaType} TMDB ${media.tmdbId})`,
            { label: 'Request Resync' }
          );
          continue;
        }

        let found = false;

        try {
          if (media.mediaType === MediaType.MOVIE) {
            const server = settings.radarr.find((r) => r.id === serviceId);
            if (server) {
              const radarrApi = new RadarrAPI({
                apiKey: server.apiKey,
                url: RadarrAPI.buildUrl(server, '/api/v3'),
              });
              await radarrApi.getMovie({ id: externalId });
              found = true;
            }
          } else {
            const server = settings.sonarr.find((s) => s.id === serviceId);
            if (server) {
              const sonarrApi = new SonarrAPI({
                apiKey: server.apiKey,
                url: SonarrAPI.buildUrl(server, '/api/v3'),
              });
              await sonarrApi.getSeriesById(externalId);
              found = true;
            }
          }
        } catch {
          // API call failed → item not in Radarr/Sonarr
          found = false;
        }

        if (found) {
          synced++;
        } else {
          request.status = MediaRequestStatus.FAILED;
          await requestRepository.save(request);

          // Also reset media status if no other approved requests remain
          const otherApproved = await requestRepository.count({
            where: {
              media: { id: media.id },
              status: MediaRequestStatus.APPROVED,
            },
          });
          if (otherApproved === 0) {
            const status = is4k ? 'status4k' : 'status';
            if (
              media[status] === MediaStatus.PROCESSING ||
              media[status] === MediaStatus.PENDING
            ) {
              media[status] = MediaStatus.UNKNOWN;
              await mediaRepository.save(media);
            }
          }

          failed++;
          logger.warn(
            `Resync: marked request #${request.id} as failed — ${media.mediaType} (TMDB ${media.tmdbId}) not found in ${media.mediaType === MediaType.MOVIE ? 'Radarr' : 'Sonarr'}`,
            { label: 'Request Resync' }
          );
        }
      }

      logger.info(
        `Resync complete: ${synced} OK, ${failed} orphaned, ${recovered} recovered`,
        { label: 'Request Resync' }
      );

      return res.status(200).json({ synced, failed, recovered });
    } catch (e) {
      logger.error('Error during request resync', {
        label: 'Request Resync',
        errorMessage: e.message,
      });
      next({ status: 500, message: 'Resync failed.' });
    }
  }
);

export default requestRoutes;
