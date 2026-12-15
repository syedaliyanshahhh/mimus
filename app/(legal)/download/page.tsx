import { Apple, Monitor } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Download · Mimus' };

// Fixed asset names, uploaded by the release job in .github/workflows/desktop.yml.
const RELEASES = 'https://github.com/syedaliyanshahhh/mimus/releases/latest/download';
const BUTTON =
  'flex flex-1 items-center justify-center gap-2 rounded-md px-4 py-3 text-sm font-medium transition-colors';

export default function DownloadPage() {
  return (
    <div className="flex min-h-[60vh] flex-col justify-center gap-6 text-ink-muted">
      <div className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold text-ink">Mimus for desktop</h1>
        <p>
          Everything from the web app, plus Mimus in your menu bar or system tray, native reminders
          before your meetings, and sign-in from your browser.
        </p>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row">
        <a
          href={`${RELEASES}/Mimus.dmg`}
          download
          className={`${BUTTON} bg-ink text-ink-foreground hover:bg-ink/90`}
        >
          <Apple aria-hidden className="size-4" />
          Download for Mac
        </a>
        <a
          href={`${RELEASES}/Mimus-setup.exe`}
          download
          className={`${BUTTON} border border-ink text-ink hover:bg-paper`}
        >
          <Monitor aria-hidden className="size-4" />
          Download for Windows
        </a>
      </div>
      <p className="text-sm">
        macOS (Apple silicon and Intel) · Windows 10 or 11. Sign in with your usual account. The
        apps aren&apos;t code-signed yet, so macOS and Windows show a warning the first time you
        open them.{' '}
        <Link href="/" className="underline underline-offset-2 hover:text-ink">
          Back to Mimus
        </Link>
      </p>
    </div>
  );
}
