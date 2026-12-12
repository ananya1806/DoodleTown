/** @type {import('next').NextConfig} */
export default {
  transpilePackages: ["@doodle/shared"],
  async rewrites() {
    return [{ source: "/api/:path*", destination: `http://localhost:${process.env.SERVER_PORT || 4000}/:path*` }];
  },
};
