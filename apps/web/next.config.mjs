if (
  process.env.VERCEL_ENV === 'production' &&
  !process.env.NEXT_PUBLIC_API_URL
) {
  throw new Error(
    'NEXT_PUBLIC_API_URL must be set to the hosted Chhapai API URL for production builds.',
  );
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(process.env.BUILD_STANDALONE === 'true' ? { output: 'standalone' } : {}),
  reactStrictMode: true,
  poweredByHeader: false,
  webpack: (config) => {
    config.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs']
    };
    return config;
  }
};

export default nextConfig;
