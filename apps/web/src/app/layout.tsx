import type { ReactNode } from 'react';
import { themeScript } from '@/components/theme';
import { POSITIONING, PRODUCT_NAME } from '@/lib/brand';
import './globals.css';

export const metadata = { title: PRODUCT_NAME, description: POSITIONING, applicationName: PRODUCT_NAME };
export const viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The script below sets data-theme before React hydrates.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
