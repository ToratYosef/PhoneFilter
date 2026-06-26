import type { NextConfig } from "next";

function publicDevOrigin() {
  const publicUrl = process.env.PHONEFILTER_PUBLIC_URL?.trim();

  if (!publicUrl) {
    return [];
  }

  try {
    return [new URL(publicUrl).hostname];
  } catch {
    return [];
  }
}

const nextConfig: NextConfig = {
  allowedDevOrigins: publicDevOrigin(),
  typedRoutes: false,
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
