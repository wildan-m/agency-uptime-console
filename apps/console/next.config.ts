import { resolve } from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
  // npm workspaces hoist dependencies to the repository root.
  turbopack: { root: resolve(process.cwd(), '../..') },
};

export default nextConfig;
