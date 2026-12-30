import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "YouTube 转博客文章", robots: { index: false }, other: { google: "notranslate" } };

export default function Layout({ children }: { children: React.ReactNode }) {
  // Browser extensions add attributes to <html> before React loads; that is not our mismatch to report.
  return <html lang="zh-CN" suppressHydrationWarning><body>{children}</body></html>;
}
