import { readFileSync } from 'node:fs';

function isReceiptPreview() {
  return process.env.VERCEL_ENV === 'preview' && process.env.APP_ENV === 'preview' &&
    process.env.VERCEL_GIT_COMMIT_REF === 'codex/rf1216';
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Shopify App Proxy forwards the target with a trailing slash. A Next.js 308
  // would be resolved against the storefront domain and turn the API call into
  // a storefront 404, so the route must accept both forms directly.
  skipTrailingSlashRedirect: true,
  webpack(config, { nextRuntime, webpack }) {
    if (nextRuntime === 'edge' && isReceiptPreview()) {
      // This is the exact public module emitted by the Preview build. Never
      // interpolate request parameters or deployment settings into JavaScript.
      const source = readFileSync('public/liff/receipt-rf1216-v3.js', 'utf8');
      if (!source.includes('takeReceiptLaunch') || /<\/script|<!--/i.test(source)) {
        throw new Error('Unexpected Preview receipt module');
      }
      config.plugins.push(new webpack.DefinePlugin({
        __RF_PREVIEW_RECEIPT_SOURCE__: JSON.stringify(source),
      }));
    }
    return config;
  },
  async headers() {
    if (!isReceiptPreview()) return [];
    // Both LIFF documents execute the same versioned, account-independent file.
    // Never cache the documents or the API response here.
    return [{
      source: '/liff/receipt-rf1216-v3.js',
      headers: [{ key: 'Cache-Control', value: 'private, max-age=600, immutable' }],
    }];
  },
  async redirects() {
    return [
      { source: '/supply', destination: '/jar-exchange/manage?tab=codes', permanent: true },
      { source: '/supply/codes', destination: '/jar-exchange/manage?tab=codes', permanent: true },
      { source: '/supply/members', destination: '/jar-exchange/members', permanent: true },
      { source: '/supply/rewards', destination: '/jar-exchange/manage?tab=rewards', permanent: true },
      { source: '/supply/:path*', destination: '/jar-exchange/manage?tab=codes', permanent: true },
    ];
  },
  // 勿將 @prisma/client 打包進 server action，否則 schema 更新後仍會 Unknown argument
  serverExternalPackages: ['@prisma/client', 'bcryptjs'],
  experimental: {
    optimizePackageImports: ['lucide-react', 'recharts', 'date-fns'],
    serverActions: {
      bodySizeLimit: '16mb',
    },
  },
};

export default nextConfig;
