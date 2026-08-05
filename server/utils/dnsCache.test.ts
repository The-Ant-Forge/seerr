import logger from '@server/logger';
import { createThrottledLogger } from '@server/utils/dnsCache';

vi.mock('@server/logger', () => ({
  default: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

const mockLogger = logger as unknown as {
  error: ReturnType<typeof vi.fn>;
  debug: ReturnType<typeof vi.fn>;
};

const HOUR = 60 * 60 * 1000;
const MESSAGE = 'Failed to refresh DNS for example.test: No DNS records found';

describe('createThrottledLogger', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes the first occurrence straight through, labelled', () => {
    createThrottledLogger().error(MESSAGE);

    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockLogger.error).toHaveBeenCalledWith(MESSAGE, {
      label: 'DNS Cache',
    });
  });

  it('suppresses repeats of the same message within the window', () => {
    const throttled = createThrottledLogger();

    // dns-caching hits this once per lookup against a stale entry; on a broken
    // resolver that was ~3 per minute, forever.
    for (let i = 0; i < 500; i++) throttled.error(MESSAGE);

    expect(mockLogger.error).toHaveBeenCalledTimes(1);
  });

  it('emits one summary per hour carrying the suppressed count', () => {
    const throttled = createThrottledLogger();

    throttled.error(MESSAGE); // logged immediately
    for (let i = 0; i < 9; i++) throttled.error(MESSAGE); // suppressed
    expect(mockLogger.error).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(HOUR);
    throttled.error(MESSAGE); // window elapsed -> summary

    expect(mockLogger.error).toHaveBeenCalledTimes(2);
    expect(mockLogger.error).toHaveBeenLastCalledWith(MESSAGE, {
      label: 'DNS Cache',
      repeatedSinceLastReport: 10,
    });
  });

  it('resets the count after each summary', () => {
    const throttled = createThrottledLogger();

    throttled.error(MESSAGE);
    throttled.error(MESSAGE);
    vi.advanceTimersByTime(HOUR);
    throttled.error(MESSAGE); // summary with 2

    throttled.error(MESSAGE);
    vi.advanceTimersByTime(HOUR);
    throttled.error(MESSAGE); // summary should count only the new ones

    expect(mockLogger.error).toHaveBeenLastCalledWith(MESSAGE, {
      label: 'DNS Cache',
      repeatedSinceLastReport: 2,
    });
  });

  it('tracks each distinct message independently', () => {
    const throttled = createThrottledLogger();

    throttled.error('Failed to refresh DNS for a.test: No DNS records found');
    throttled.error('Failed to refresh DNS for b.test: No DNS records found');
    throttled.error('Failed to refresh DNS for a.test: No DNS records found');

    // one per distinct hostname, the repeat of a.test suppressed
    expect(mockLogger.error).toHaveBeenCalledTimes(2);
  });

  it('throttles levels separately so a debug flood cannot mask an error', () => {
    const throttled = createThrottledLogger();

    throttled.debug(MESSAGE);
    throttled.error(MESSAGE);

    expect(mockLogger.debug).toHaveBeenCalledTimes(1);
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
  });
});
