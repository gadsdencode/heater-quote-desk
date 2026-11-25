import type { Metadata } from "next";
import "@fontsource-variable/dm-sans";
import "@fontsource/barlow-condensed/600.css";
import "./globals.css";
export const metadata: Metadata = {
  title: "Quote Desk | Heaters & Controls",
  description:
    "Source-backed product matching and quote preparation for Heaters & Controls Company.",
  icons: {
    icon: "/images/hcc-logo.jpg",
    apple: "/images/hcc-logo.jpg",
  },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
