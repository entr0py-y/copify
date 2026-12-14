import type { CSSProperties } from 'react';
import { HomeClient } from '@/components/HomeClient';
import { Backdrop } from '@/components/Backdrop';
import { Logo } from '@/components/Logo';

export const dynamic = 'force-dynamic';

const delay = (ms: number) => ({ '--d': `${ms}ms` }) as CSSProperties;

export default function Home() {
  return (
    <div className="shell">
      <Backdrop />
      <header className="topbar rise">
        <a href="/" className="logo" aria-label="Copify home">
          <Logo />
        </a>
        <span className="topbar-note">No account needed</span>
      </header>

      <main className="stage">
        <div className="intro rise" style={delay(80)}>
          <h1 className="headline">
            Move text, images &amp; files
            <br />
            <em>between devices.</em>
          </h1>
          <p className="lede">Get a short code on one device. Type it on the other.</p>
        </div>

        <HomeClient />
      </main>

      <footer className="foot rise" style={delay(240)}>
        Codes work once and expire after 10 minutes.
      </footer>
    </div>
  );
}
