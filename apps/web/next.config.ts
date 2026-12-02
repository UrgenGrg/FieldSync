import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  transpilePackages: ["@fieldsync/contracts"],
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
