/**
 * @type {import('next').NextConfig}
 */
const nextConfig = {
  env: {
    commitTag: process.env.COMMIT_TAG || 'local',
    unsafeDoNotUseDemo: process.env.UNSAFE_DO_NOT_USE_DEMO,
  },
  images: {
    remotePatterns: [
      { hostname: 'gravatar.com' },
      { hostname: 'image.tmdb.org' },
      { hostname: 'artworks.thetvdb.com' },
      { hostname: 'plex.tv' },
    ],
  },
  transpilePackages: ['country-flag-icons'],
  // We build with `next build --webpack` (see 999de4c1 — Turbopack SSR
  // externalizes transitive deps), so the webpack SVGR rule is the one that
  // actually runs. Without it `import Logo from './x.svg'` resolves to Next's
  // static-image object instead of a component and every <Logo /> throws
  // "Element type is invalid". The turbopack rule is kept for `next dev`.
  webpack(config) {
    config.module.rules.push({
      test: /\.svg$/,
      issuer: /\.(js|ts)x?$/,
      use: ['@svgr/webpack'],
    });

    return config;
  },
  turbopack: {
    rules: {
      '*.svg': {
        loaders: ['@svgr/webpack'],
        as: '*.js',
      },
    },
  },
  experimental: {
    largePageDataBytes: 512 * 1000,
  },
};

export default nextConfig;
