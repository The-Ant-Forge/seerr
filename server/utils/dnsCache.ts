import logger from '@server/logger';
import { DnsCacheManager } from 'dns-caching';

export let dnsCache: DnsCacheManager | undefined;

type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const REPEAT_SUMMARY_INTERVAL = 60 * 60 * 1000; // 1 hour

/**
 * `dns-caching` refreshes each cached hostname on a timer and logs an error every
 * time a refresh fails. It resolves via `dns.Resolver`, which queries nameservers
 * directly instead of going through the OS resolver — so it can fail permanently on
 * a machine that otherwise resolves names perfectly well. c-ares falls back to
 * 127.0.0.1 when it cannot parse the system nameserver list (stale `fec0::/16`
 * entries on virtual adapters are a common cause on Windows), and if nothing
 * answers there every refresh fails forever.
 *
 * Left alone that produces one error per hostname per refresh interval,
 * indefinitely — on this project it reached ~4,300 log lines a day and drowned out
 * everything else. Throttle repeats so the first occurrence is still reported
 * loudly, then at most one summary per hour carrying the suppressed count.
 */
export function createThrottledLogger() {
  const seen = new Map<string, { suppressed: number; windowStart: number }>();

  const wrap =
    (level: LogLevel) =>
    (message: string): void => {
      const key = `${level}:${message}`;
      const now = Date.now();
      const entry = seen.get(key);

      if (!entry) {
        seen.set(key, { suppressed: 0, windowStart: now });
        logger[level](message, { label: 'DNS Cache' });
        return;
      }

      entry.suppressed += 1;

      if (now - entry.windowStart >= REPEAT_SUMMARY_INTERVAL) {
        logger[level](message, {
          label: 'DNS Cache',
          repeatedSinceLastReport: entry.suppressed,
        });
        entry.suppressed = 0;
        entry.windowStart = now;
      }
    };

  return {
    error: wrap('error'),
    warn: wrap('warn'),
    info: wrap('info'),
    debug: wrap('debug'),
  };
}

export function initializeDnsCache({
  forceMinTtl,
  forceMaxTtl,
}: {
  forceMinTtl?: number;
  forceMaxTtl?: number;
}) {
  if (dnsCache) {
    logger.warn('DNS Cache is already initialized', { label: 'DNS Cache' });
    return;
  }

  logger.info('Initializing DNS Cache', { label: 'DNS Cache' });

  dnsCache = new DnsCacheManager({
    logger: createThrottledLogger(),
    forceMinTtl: typeof forceMinTtl === 'number' ? forceMinTtl * 1000 : 0,
    forceMaxTtl: typeof forceMaxTtl === 'number' ? forceMaxTtl * 1000 : -1,
  });
  dnsCache.initialize();
}
