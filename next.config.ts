import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  // Finance data and the QuickBooks OAuth round trip must never sit in a
  // browser or proxy cache (Intuit's app review checks for this).
  async headers() {
    const noStore = [{ key: 'Cache-Control', value: 'no-store' }];
    return ['/api/connectors/quickbooks/:path*', '/canopy/finance', '/ground/invoice/:path*'].map(
      (source) => ({ source, headers: noStore }),
    );
  },
  async redirects() {
    return [{ source: '/dashboard', destination: '/sky', permanent: false }];
  },
};

export default nextConfig;
