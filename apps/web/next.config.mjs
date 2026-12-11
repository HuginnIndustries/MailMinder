/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  images: {
    unoptimized: true,
  },
  async rewrites() {
    // The MailMinder API server is a separate process (default 127.0.0.1:8787).
    // Proxying /api keeps the web shell same-origin: no CORS, cookies-free,
    // and EventSource/fetch work without hardcoding the server address.
    const target = process.env.MAILMINDER_API_URL ?? 'http://127.0.0.1:8787'
    return [
      {
        source: '/api/:path*',
        destination: `${target}/api/:path*`,
      },
    ]
  },
}

export default nextConfig
