import type { Metadata } from "next";
import { Bodoni_Moda, IBM_Plex_Mono, IBM_Plex_Sans, Instrument_Sans } from "next/font/google";
import { Providers } from "./providers";
import "./globals.css";
import { SmoothScroll } from "@/components/smooth-scroll";

const sans = IBM_Plex_Sans({ variable: "--font-plex-sans", subsets: ["latin"], weight: ["400", "500"] });
const mono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin"], weight: ["400", "500"] });
const display = Instrument_Sans({
  variable: "--font-instrument-sans",
  subsets: ["latin"],
  weight: ["400", "500"],
  style: ["normal", "italic"],
});

const serif = Bodoni_Moda({ variable: "--font-bodoni", subsets: ["latin"], weight: ["400", "500"], style: ["normal", "italic"] });

export const metadata: Metadata = {
  title: { default: "BLACKOUT · Private, Proof-Native Settlement", template: "%s · BLACKOUT" },
  description: "Private, proof-native settlement for autonomous markets on Robinhood Chain.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} ${display.variable} ${serif.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        <SmoothScroll />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
