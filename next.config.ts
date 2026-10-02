import type { NextConfig } from 'next';
const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The Creative Engine reads its font files at runtime (lib/creative/compose.tsx):
  // ship them with the route that composes creatives.
  outputFileTracingIncludes: { '/api/creatives': ['./lib/creative/fonts/*.woff'] },
};
export default nextConfig;
