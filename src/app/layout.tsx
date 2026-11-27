import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'UniSave — Everything you want to save. In one place.',
  description:
    'UniSave is a premium universal media downloader utility. Paste a supported media link and access available audio or video download options in seconds.',
  keywords: [
    'UniSave',
    'media downloader',
    'video saver',
    'audio extraction',
    'clean downloader',
    'YouTube',
    'Instagram',
    'TikTok',
    'X',
    'Reddit',
  ],
  authors: [{ name: 'UniSave Engineering' }],
  creator: 'UniSave',
  publisher: 'UniSave',
  robots: 'index, follow',
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: 'https://unisave.app',
    title: 'UniSave — Everything you want to save. In one place.',
    description:
      'Paste a supported media link and access available audio or video download options in seconds. Clean, private, zero-ad media utility.',
    siteName: 'UniSave',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'UniSave — Everything you want to save. In one place.',
    description:
      'Paste a supported media link and access available audio or video download options in seconds.',
  },
  icons: {
    icon: '/favicon.ico',
  },
};

export const viewport: Viewport = {
  themeColor: '#0B0C10',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} dark scroll-smooth`}>
      <head>
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
      </head>
      <body className="bg-[#0B0C10] text-[#F5F5F7] min-h-screen antialiased selection:bg-[#7775FF]/30 selection:text-white">
        {children}
      </body>
    </html>
  );
}
