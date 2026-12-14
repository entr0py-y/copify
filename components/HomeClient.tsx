'use client';
import { useState, type CSSProperties } from 'react';
import { SendSection } from './SendSection';
import { ReceiveSection } from './ReceiveSection';
import { Segmented } from './Segmented';

type Tab = 'send' | 'receive';

const TABS = [
  { value: 'send', label: 'Send' },
  { value: 'receive', label: 'Receive' },
] as const;

export function HomeClient() {
  const [tab, setTab] = useState<Tab>('send');

  return (
    <section className="card rise" style={{ '--d': '160ms' } as CSSProperties} aria-label="Copify">
      <Segmented options={TABS} value={tab} onChange={setTab} label="Send or receive" />

      {/* Both stay mounted so switching tabs never loses a code or a result. */}
      <div className="pane" hidden={tab !== 'send'}>
        <SendSection />
      </div>
      <div className="pane" hidden={tab !== 'receive'}>
        <ReceiveSection active={tab === 'receive'} />
      </div>
    </section>
  );
}
