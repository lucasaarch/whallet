import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
	applicationName: "Whallet",
	description: "Finanças pessoais PF + PJ",
	icons: {
		icon: [
			{ url: "/icon.svg", type: "image/svg+xml" },
			{ url: "/icon-32.png", type: "image/png", sizes: "32x32" },
		],
		apple: "/apple-touch-icon.png",
	},
	robots: { index: false, follow: false },
};

export const viewport: Viewport = {
	themeColor: "#05070a",
	colorScheme: "dark",
	width: "device-width",
	initialScale: 1,
	viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
	return (
		<html lang="pt-BR" className={`${GeistSans.variable} ${GeistMono.variable}`}>
			<body>{children}</body>
		</html>
	);
}
