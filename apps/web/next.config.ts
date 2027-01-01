import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';

const config: NextConfig = {
  output: 'standalone',
  agentRules: false,
  // Development access traces can contain raw request queries or browser data.
  // Keep the application diagnostics and framework build/error reporting separate.
  logging: false,
  images: {
    // Keep the default small widths and fill the jump from 384px to 640px.
    imageSizes: [32, 48, 64, 96, 128, 256, 320, 384, 480, 576],
  },
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  poweredByHeader: false,
};
export default config;
