import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  eslint: {
    // Prevents ESLint warnings/formatting rules from halting production builds
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;