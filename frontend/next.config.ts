import { existsSync } from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';

// Load the repository-root .env, which configures the CLI, into the frontend's server with
// process.loadEnvFile, which leaves every variable already set untouched, so frontend/.env.local
// and the shell environment win.
const rootEnvPath = path.join(__dirname, '..', '.env');
if (existsSync(rootEnvPath)) process.loadEnvFile(rootEnvPath);

/** @type {import('next').NextConfig} */
const nextConfig: NextConfig = {
  // Tell the browser only whether /api/rpc is configured. QUICKNODE_RPC_URL and RPC_HEADERS
  // stay on the server: the URL can carry credentials and the headers carry API keys.
  env: {
    QUICKNODE_RPC_CONFIGURED: process.env.QUICKNODE_RPC_URL?.trim() ? 'true' : '',
  },
  webpack: (config) => {
    config.externals.push('pino-pretty', 'lokijs', 'encoding');
    return config;
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'raw.githubusercontent.com',
        pathname: '/trustwallet/assets/**',
      },
    ],
  },
};

export default nextConfig;
