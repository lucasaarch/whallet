import type { NextConfig } from "next";

// Em produção a UI é um export estático servido pelo back-end (mesmo domínio).
// No `next dev` não há export: as chamadas a /api e /auth vão por proxy para a API local.
const dev = process.env.NODE_ENV === "development";
const api = process.env.WHALLET_API ?? "http://localhost:8080";

const config: NextConfig = {
	output: dev ? undefined : "export",
	trailingSlash: true,
	images: { unoptimized: true },
	// O repositório tem dois package-lock (raiz e web/): a raiz do front é esta pasta.
	turbopack: { root: __dirname },
	...(dev
		? {
				skipTrailingSlashRedirect: true,
				rewrites: async () => [
					{ source: "/api/:path*", destination: `${api}/api/:path*` },
					{ source: "/auth/:path*", destination: `${api}/auth/:path*` },
				],
			}
		: {}),
};

export default config;
