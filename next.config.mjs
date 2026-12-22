import { createRequire } from 'node:module';

// Only the isolated Preview compiles a self-contained, account-independent
// starter. It runs while the existing order page is loading, not after it.
function directReceiptStarter(edge = false) {
  const { buildSync } = createRequire(import.meta.url)('esbuild');
  const bundle = buildSync({
    entryPoints: edge ? ['components/liff/receipt-direct.ts'] : ['components/liff/receipt-entry.ts'],
    platform: 'browser', target: 'es2020',
    write: false, format: 'iife', bundle: true, minify: true, globalName: 'starter',
  }).outputFiles[0].text;
  if (!bundle.includes(edge ? 'preview-warm' : 'takeReceiptLaunch') || /<\/script|<!--/i.test(bundle)) throw Error('Invalid receipt starter');
  if (edge) return '(()=>{' + bundle + '\n})();';
  return '(()=>{' + bundle + '\nwindow.__rf1216Boot=starter;})();';
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Shopify App Proxy forwards the target with a trailing slash. A Next.js 308
  // would be resolved against the storefront domain and turn the API call into
  // a storefront 404, so the route must accept both forms directly.
  skipTrailingSlashRedirect: true,
  webpack(config, { nextRuntime, webpack }) {
    if ((nextRuntime === 'nodejs' || nextRuntime === 'edge') && process.env.VERCEL_ENV === 'preview' &&
        process.env.APP_ENV === 'preview' && process.env.VERCEL_GIT_COMMIT_REF === 'codex/rf1216') {
      config.plugins.push(new webpack.DefinePlugin(nextRuntime === 'edge' ? {
        __RF_EDGE_STARTER__: JSON.stringify(directReceiptStarter(true)),
      } : {
        __RF_DIRECT_STARTER__: JSON.stringify(directReceiptStarter()),
      }));
    }
    return config;
  },
  async headers() {
    if (process.env.VERCEL_ENV !== 'preview' || process.env.APP_ENV !== 'preview' ||
        process.env.VERCEL_GIT_COMMIT_REF !== 'codex/rf1216') return [];
    // Both LIFF documents execute the same versioned, account-independent file.
    // Never cache the documents or the API response here.
    return [{
      source: '/liff/receipt-rf1216-v4.js',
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
