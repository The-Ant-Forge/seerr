import { shouldPolyfill as shouldPolyfillLocale } from '@formatjs/intl-locale/should-polyfill.js';

const polyfillLocale = async () => {
  if (shouldPolyfillLocale()) {
    await import('@formatjs/intl-locale/polyfill.js');
  }
};

/**
 * Only `Intl.Locale` is polyfilled. `Intl.PluralRules` and `Intl.DisplayNames`
 * used to be as well, but every browser capable of running React 19 / Next 16 has
 * shipped both for years (PluralRules since 2018, DisplayNames since 2021), so
 * upstream dropped them in ba6ed6c1 and we followed.
 */
export const polyfillIntl = async () => {
  await polyfillLocale();
};
