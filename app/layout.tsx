import type { Metadata, Viewport } from 'next';
import { preconnect } from 'react-dom';
import { Inter, Instrument_Serif, JetBrains_Mono } from 'next/font/google';
import { PwaRegistry } from '@/components/PwaRegistry';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const instrumentSerif = Instrument_Serif({
  weight: '400',
  style: ['normal', 'italic'],
  subsets: ['latin'],
  variable: '--font-instrument-serif',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  weight: ['500'],
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Copify | Instant Text & Image Transfer',
  description: 'Move text, photos, videos and files between devices instantly using a short code. No login required.',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Copify',
  },
};

export const viewport: Viewport = {
  themeColor: '#f4f0e8',
  // Let the page run behind the status bar and the home indicator when installed
  // as an app; the shell pads its content clear of them (see .shell in globals.css).
  viewportFit: 'cover',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Uploads, downloads and the Wi-Fi handshake all talk to Supabase: open
  // that connection while the page loads, not on the first click.
  if (process.env.NEXT_PUBLIC_SUPABASE_URL) preconnect(process.env.NEXT_PUBLIC_SUPABASE_URL, { crossOrigin: 'anonymous' });
  return (
    <html lang="en" className={`${inter.variable} ${instrumentSerif.variable} ${jetbrainsMono.variable}`}>
      <body>
        <PwaRegistry />
        {children}
      </body>
    </html>
  );
}
