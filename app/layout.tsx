import type { Metadata, Viewport } from "next";
import "./globals.css";
import { FeedbackProvider } from "@/context/FeedbackContext";
import { PwaRegistrar } from "@/components/PwaRegistrar";

export const viewport: Viewport = {
  themeColor: "#0f172a",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "NECO AMD — Shop Floor Production & Downtime Tracker",
  description: "Automotive & Machining Division Shift Production Matrix",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "NECO Floor",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/icons/icon-192.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased selection:bg-blue-600 selection:text-white">
        <PwaRegistrar />
        <FeedbackProvider>{children}</FeedbackProvider>
      </body>
    </html>
  );
}