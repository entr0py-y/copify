'use client';
// The Wi-Fi bridge: a direct connection between two browsers on the same
// network, for sending files both ways.
//
// - One device shows a QR code holding a random room id; the other scans it.
// - The two exchange a WebRTC offer and answer through a Supabase Realtime
//   broadcast channel named after the room. That needs the internet for a
//   moment, and only carries connection details, never files.
// - There is no TURN server, so nothing is ever relayed: file bytes go
//   straight between the devices, encrypted by WebRTC (DTLS).
// - A public STUN server tells each device its own addresses. Browsers hide
//   local IPs behind random `.local` names that many phones and routers can't
//   look up; STUN adds addresses that work anyway (often the real IPv6).
// - Same network only: the devices compare the public IPv4 STUN saw. If it
//   matches, they're behind the same router and every candidate may be used
//   (traffic stays inside the router). If not, only local-network candidates
//   are kept (lanOnlySdp), so devices on different networks can't connect.

import type { SupabaseClient, RealtimeChannel } from '@supabase/supabase-js';
import { cleanFileName } from './limits';
import {
  chunkSize,
  describeCandidates,
  lanOnlySdp,
  parseBridgeMessage,
  publicIpv4s,
  sharePublicIp,
  type BridgeMessage,
} from './bridge-protocol';

export type BridgeStatus = 'signaling' | 'connecting' | 'connected' | 'closed' | 'failed';

export type BridgeTransfer = {
  id: string;
  direction: 'out' | 'in';
  name: string;
  size: number;
  done: number; // bytes sent or received so far
  status: 'queued' | 'sending' | 'sent' | 'delivered' | 'receiving' | 'received' | 'failed';
  blob?: Blob; // received files
};

export type BridgeCallbacks = {
  /** detail: technical notes on a failed connection, for troubleshooting. */
  onStatus: (status: BridgeStatus, message?: string, detail?: string) => void;
  onTransfer: (transfer: BridgeTransfer) => void;
};

const SIGNAL_TIMEOUT_MS = 10_000; // to join the Realtime channel
const WAIT_FOR_SCAN_MS = 10 * 60_000; // how long a QR code stays up
const CONNECT_TIMEOUT_MS = 25_000; // from scan to an open data channel
const RESEND_MS = 1500; // repeat join and answer messages until they get through
const ICE_GATHER_MS = 4000; // most to wait for connection details
const ICE_SETTLE_MS = 400; // after the first STUN answer, wait this long for the rest
const OFFER_FRESH_MS = 90_000; // the host's offer is made in advance; older than this, it's made again
const READ_SLICE = 4 * 1024 * 1024; // bytes read from a file at a time (the next is read while one is sent)
const BUFFER_HIGH = 4 * 1024 * 1024; // pause sending above this much queued
const BUFFER_LOW = 1024 * 1024;
const FLUSH_BYTES = 16 * 1024 * 1024; // received bytes gathered into a Blob, which the browser can keep on disk
const PROGRESS_MS = 120;
const ICE_SERVERS: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];

const NOT_SAME_WIFI =
  "Couldn't reach the other device. Both need to be on the same Wi-Fi (guest and public networks often block this).";
const NO_HOST = "Couldn't find the other device. Show a fresh QR code there and scan it again.";
const NEEDS_INTERNET = 'Connecting needs the internet for a moment. Your files then go only over Wi-Fi.';

/** Types that could run as a page if opened are kept as plain bytes. */
function safeType(type: string): string {
  if (!/^[\w.+-]+\/[\w.+-]+$/.test(type) || /html|xml|svg|javascript|ecmascript/i.test(type)) {
    return 'application/octet-stream';
  }
  return type;
}

function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const SRFLX_IPV4 = / \d{1,3}(?:\.\d{1,3}){3} \d+ typ srflx/;

/**
 * Waits until the connection's own addresses are known. Gathering can take
 * seconds to finish (a STUN server that never answers on some network
 * interface), but everything useful arrives early: local addresses at once,
 * then the STUN answers. So this stops shortly after the first STUN answer.
 * `ipv4Only`: stop at the first public IPv4, which is all the probe needs.
 */
function waitForIce(pc: RTCPeerConnection, { ipv4Only = false } = {}): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settle: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(timer);
      clearTimeout(settle);
      pc.removeEventListener('icegatheringstatechange', check);
      pc.removeEventListener('icecandidate', onCandidate);
      resolve();
    };
    const check = () => pc.iceGatheringState === 'complete' && done();
    const onCandidate = (e: RTCPeerConnectionIceEvent) => {
      const line = e.candidate?.candidate ?? '';
      if (settle || !line.includes(' typ srflx')) return;
      if (ipv4Only && !SRFLX_IPV4.test(line)) return;
      settle = setTimeout(done, ipv4Only ? 50 : ICE_SETTLE_MS);
    };
    const timer = setTimeout(done, ICE_GATHER_MS);
    pc.addEventListener('icegatheringstatechange', check);
    pc.addEventListener('icecandidate', onCandidate);
  });
}

/** This device's public IPv4 as STUN servers see it, from a throwaway connection. */
async function discoverPublicIpv4s(): Promise<string[]> {
  let pc: RTCPeerConnection | null = null;
  try {
    pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    pc.createDataChannel('probe');
    await pc.setLocalDescription(await pc.createOffer());
    await waitForIce(pc, { ipv4Only: true });
    return publicIpv4s(pc.localDescription?.sdp ?? '');
  } catch {
    return [];
  } finally {
    pc?.close();
  }
}

type Incoming = {
  id: string;
  name: string;
  size: number;
  type: string;
  received: number;
  parts: Blob[];
  pending: ArrayBuffer[];
  pendingBytes: number;
  lastEmit: number;
};

export class Bridge {
  private readonly me = randomId();
  private client: SupabaseClient | null = null;
  private channel: RealtimeChannel | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private intervals = new Set<ReturnType<typeof setInterval>>();
  private status: BridgeStatus = 'signaling';
  private queue: { id: string; file: File }[] = [];
  private sent = new Map<string, File>(); // sent files awaiting the receiver's 'got'
  private pumping = false;
  private incoming: Incoming | null = null;

  private constructor(
    private readonly roomId: string,
    private readonly role: 'host' | 'guest',
    private readonly cb: BridgeCallbacks
  ) {}

  /** Shows-the-QR side: waits in the room for the other device to scan. */
  static host(roomId: string, cb: BridgeCallbacks): Bridge {
    const b = new Bridge(roomId, 'host', cb);
    b.start();
    return b;
  }

  /** Scanning side: joins the room from the QR code. */
  static join(roomId: string, cb: BridgeCallbacks): Bridge {
    const b = new Bridge(roomId, 'guest', cb);
    b.start();
    return b;
  }

  get isOpen(): boolean {
    return this.status === 'connected' && this.dc?.readyState === 'open';
  }

  sendFiles(files: File[]): void {
    for (const file of files) {
      const id = randomId();
      this.queue.push({ id, file });
      this.cb.onTransfer({ id, direction: 'out', name: file.name, size: file.size, done: 0, status: 'queued' });
    }
    void this.pump();
  }

  /** Ends the connection. Without a message it was the user's choice. */
  close(message?: string): void {
    if (this.status === 'closed' || this.status === 'failed') return;
    const wasConnected = this.status === 'connected';
    if (this.dc?.readyState === 'open') {
      try {
        this.dc.send(JSON.stringify({ t: 'bye' } satisfies BridgeMessage));
      } catch {
        // already going
      }
    }
    this.teardown();
    this.setStatus(wasConnected || !message ? 'closed' : 'failed', message);
  }

  // ── Setup ──────────────────────────────────────────────

  private async start() {
    // Work that doesn't need the other device starts now, alongside joining
    // the room, so less is left to do once it shows up.
    if (this.role === 'host') this.offerReady = this.prepareOffer();
    else this.ownPublic = discoverPublicIpv4s(); // ready by the time the offer comes
    try {
      await this.openChannel();
    } catch {
      return this.fail(NEEDS_INTERNET);
    }
    if (this.status !== 'signaling') return;

    if (this.role === 'host') {
      this.after(WAIT_FOR_SCAN_MS, () => this.status === 'signaling' && this.fail('The QR code expired. Show a new one.'));
    } else {
      this.setStatus('connecting');
      this.after(CONNECT_TIMEOUT_MS, () => this.status !== 'connected' && this.fail(this.pc ? NOT_SAME_WIFI : NO_HOST));
      this.repeat(() => !this.pc && this.signal('join', { from: this.me }));
    }
  }

  private async openChannel() {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) throw new Error('Supabase is not configured');
    const { createClient } = await import('@supabase/supabase-js');
    this.client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const channel = this.client.channel(`bridge:${this.roomId}`, { config: { broadcast: { self: false } } });
    this.channel = channel;

    if (this.role === 'host') {
      channel.on('broadcast', { event: 'join' }, ({ payload }) => this.onJoin(payload));
      channel.on('broadcast', { event: 'answer' }, ({ payload }) => this.onAnswer(payload));
    } else {
      channel.on('broadcast', { event: 'offer' }, ({ payload }) => this.onOffer(payload));
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), SIGNAL_TIMEOUT_MS);
      channel.subscribe((state) => {
        if (state === 'SUBSCRIBED') {
          clearTimeout(timer);
          resolve();
        } else if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
          clearTimeout(timer);
          reject(new Error(state));
        }
      });
    });
  }

  private signal(event: string, payload: Record<string, unknown>) {
    void this.channel?.send({ type: 'broadcast', event, payload });
  }

  // Host: the first device to scan becomes the peer; everyone after is ignored.
  private peerId: string | null = null;
  private offerReady: Promise<void> = Promise.resolve();
  private offerMadeAt = 0;
  private offerSdp: string | null = null;
  private answered = false;
  // Guest: this device's public IPv4s, looked up while waiting for the offer.
  private ownPublic: Promise<string[]> = Promise.resolve([]);
  // Notes for the error details.
  private sameRouter: boolean | null = null;
  private remoteSdp: string | null = null;

  private async onJoin(payload: { from?: unknown }) {
    if (typeof payload?.from !== 'string') return;
    if (this.peerId) {
      // Our offer may have been lost: send it again.
      if (payload.from === this.peerId && this.offerSdp) this.signal('offer', { to: this.peerId, sdp: this.offerSdp });
      return;
    }
    this.peerId = payload.from;
    this.setStatus('connecting');
    this.after(CONNECT_TIMEOUT_MS, () => this.status !== 'connected' && this.fail(NOT_SAME_WIFI));

    try {
      // Made while the QR code was up. If it waited long, the network may have changed.
      if (Date.now() - this.offerMadeAt > OFFER_FRESH_MS) {
        this.dropPeer();
        this.offerReady = this.prepareOffer();
      }
      await this.offerReady;
    } catch {
      return this.fail(NOT_SAME_WIFI);
    }
    if (this.status !== 'connecting') return;
    // Sent whole: the guest needs our public IPv4 to compare. Each side filters what it receives.
    this.offerSdp = this.pc!.localDescription!.sdp;
    this.signal('offer', { to: this.peerId, sdp: this.offerSdp });
  }

  /** Host: the connection and its offer, ready before anyone scans. */
  private prepareOffer(): Promise<void> {
    this.offerMadeAt = Date.now();
    const ready = (async () => {
      const pc = this.createPeer();
      this.attachChannel(pc.createDataChannel('copify', { ordered: true }));
      await pc.setLocalDescription(await pc.createOffer());
      await waitForIce(pc);
    })();
    ready.catch(() => {}); // reported when the offer is needed
    return ready;
  }

  private dropPeer() {
    if (this.dc) {
      this.dc.onopen = this.dc.onclose = this.dc.onmessage = null;
      this.dc.close();
    }
    if (this.pc) {
      this.pc.onconnectionstatechange = null;
      this.pc.close();
    }
    this.dc = null;
    this.pc = null;
  }

  private async onAnswer(payload: { from?: unknown; sdp?: unknown }) {
    if (this.answered || payload?.from !== this.peerId || typeof payload.sdp !== 'string' || !this.pc) return;
    this.answered = true;
    this.sameRouter = sharePublicIp(publicIpv4s(this.offerSdp ?? ''), publicIpv4s(payload.sdp));
    this.remoteSdp = this.sameRouter ? payload.sdp : lanOnlySdp(payload.sdp);
    try {
      await this.pc.setRemoteDescription({ type: 'answer', sdp: this.remoteSdp });
    } catch {
      this.fail(NOT_SAME_WIFI);
    }
  }

  // Guest
  private async onOffer(payload: { to?: unknown; sdp?: unknown }) {
    if (payload?.to !== this.me || typeof payload.sdp !== 'string' || this.pc) return;
    const offer = payload.sdp;
    const pc = this.createPeer();
    pc.ondatachannel = (e) => this.attachChannel(e.channel);
    try {
      this.sameRouter = sharePublicIp(await this.ownPublic, publicIpv4s(offer));
      this.remoteSdp = this.sameRouter ? offer : lanOnlySdp(offer);
      await pc.setRemoteDescription({ type: 'offer', sdp: this.remoteSdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await waitForIce(pc);
    } catch {
      return this.fail(NOT_SAME_WIFI);
    }
    if (this.status !== 'connecting') return;
    // Not behind the same router: offer only local addresses, so the host's check agrees.
    const sdp = this.sameRouter ? pc.localDescription!.sdp : lanOnlySdp(pc.localDescription!.sdp);
    // Repeat until connected, in case a broadcast is lost.
    this.repeat(() => this.status === 'connecting' && this.signal('answer', { from: this.me, sdp }));
  }

  private createPeer(): RTCPeerConnection {
    // STUN only, never TURN: nothing is relayed through a server.
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.pc = pc;
    let lostTimer: ReturnType<typeof setTimeout> | undefined;
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === 'failed') {
        this.status === 'connected' ? this.close('Lost the connection to the other device.') : this.fail(NOT_SAME_WIFI);
      } else if (state === 'disconnected' && this.status === 'connected') {
        // Often comes back on its own after a Wi-Fi blip.
        lostTimer = this.after(6000, () => pc.connectionState !== 'connected' && this.close('Lost the connection to the other device.'));
      } else if (state === 'connected' && lostTimer) {
        clearTimeout(lostTimer);
        this.timers.delete(lostTimer);
      }
    };
    return pc;
  }

  private attachChannel(dc: RTCDataChannel) {
    this.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = BUFFER_LOW;
    dc.onopen = () => {
      this.setStatus('connected');
      this.stopSignaling();
      void this.pump();
    };
    dc.onclose = () => {
      if (this.status === 'connected') this.close('The other device disconnected.');
    };
    dc.onmessage = (e) => this.onMessage(e.data);
  }

  // ── Sending ────────────────────────────────────────────

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length && this.isOpen) {
        await this.sendOne(this.queue.shift()!);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async sendOne({ id, file }: { id: string; file: File }) {
    const dc = this.dc!;
    const step = chunkSize(this.pc?.sctp?.maxMessageSize);
    const send = (m: BridgeMessage) => dc.send(JSON.stringify(m));
    send({ t: 'file', id, name: file.name, size: file.size, type: file.type });
    this.emitOut(id, file, 0, 'sending');

    // The next slice is read from disk while this one is sent.
    const read = (offset: number) => {
      const slice = file.slice(offset, offset + READ_SLICE).arrayBuffer();
      slice.catch(() => {}); // reported when it's awaited
      return slice;
    };
    let last = 0;
    try {
      let ahead = read(0);
      for (let offset = 0; offset < file.size; offset += READ_SLICE) {
        const bytes = new Uint8Array(await ahead);
        if (offset + READ_SLICE < file.size) ahead = read(offset + READ_SLICE);
        for (let i = 0; i < bytes.length; i += step) {
          if (dc.bufferedAmount > BUFFER_HIGH) await this.drained(dc);
          if (dc.readyState !== 'open') throw new Error('closed');
          dc.send(bytes.subarray(i, i + step));
        }
        const now = Date.now();
        if (now - last > PROGRESS_MS) {
          last = now;
          this.emitOut(id, file, Math.max(0, offset + bytes.length - dc.bufferedAmount), 'sending');
        }
      }
      send({ t: 'done', id });
      this.sent.set(id, file);
      this.emitOut(id, file, file.size, 'sent');
    } catch {
      // Unreadable file or a closed channel. A short file fails on the receiving side too.
      if (dc.readyState === 'open') send({ t: 'done', id });
      this.emitOut(id, file, 0, 'failed');
    }
  }

  private drained(dc: RTCDataChannel): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        dc.removeEventListener('bufferedamountlow', done);
        dc.removeEventListener('close', done);
        resolve();
      };
      dc.addEventListener('bufferedamountlow', done);
      dc.addEventListener('close', done);
    });
  }

  private emitOut(id: string, file: File, done: number, status: BridgeTransfer['status']) {
    this.cb.onTransfer({ id, direction: 'out', name: file.name, size: file.size, done, status });
  }

  // ── Receiving ──────────────────────────────────────────

  private onMessage(data: unknown) {
    if (data instanceof ArrayBuffer) return this.onBytes(data);
    if (typeof data !== 'string') return;
    const m = parseBridgeMessage(data);
    if (!m) return;

    if (m.t === 'bye') return this.close('The other device disconnected.');
    if (m.t === 'got') {
      const file = this.sent.get(m.id);
      if (file) {
        this.sent.delete(m.id);
        this.emitOut(m.id, file, file.size, 'delivered');
      }
      return;
    }

    if (m.t === 'file') {
      if (this.incoming) this.emitIn(this.incoming, 'failed');
      this.incoming = {
        id: m.id,
        name: cleanFileName(m.name) || 'file',
        size: m.size,
        type: safeType(m.type),
        received: 0,
        parts: [],
        pending: [],
        pendingBytes: 0,
        lastEmit: 0,
      };
      this.emitIn(this.incoming, 'receiving');
      if (m.size === 0) return; // 'done' follows straight away
    }

    if (m.t === 'done') {
      const f = this.incoming;
      if (!f || f.id !== m.id) return;
      this.incoming = null;
      this.flush(f);
      if (f.received !== f.size) return this.emitIn(f, 'failed');
      const blob = new Blob(f.parts, { type: f.type });
      this.emitIn(f, 'received', blob);
      this.dc?.send(JSON.stringify({ t: 'got', id: f.id } satisfies BridgeMessage));
    }
  }

  private onBytes(buf: ArrayBuffer) {
    const f = this.incoming;
    if (!f) return;
    f.pending.push(buf);
    f.pendingBytes += buf.byteLength;
    f.received += buf.byteLength;
    if (f.pendingBytes >= FLUSH_BYTES) this.flush(f);
    const now = Date.now();
    if (now - f.lastEmit > PROGRESS_MS) {
      f.lastEmit = now;
      this.emitIn(f, 'receiving');
    }
  }

  private flush(f: Incoming) {
    if (!f.pending.length) return;
    f.parts.push(new Blob(f.pending));
    f.pending = [];
    f.pendingBytes = 0;
  }

  private emitIn(f: Incoming, status: BridgeTransfer['status'], blob?: Blob) {
    this.cb.onTransfer({ id: f.id, direction: 'in', name: f.name, size: f.size, done: f.received, status, blob });
  }

  // ── Plumbing ───────────────────────────────────────────

  private setStatus(status: BridgeStatus, message?: string, detail?: string) {
    this.status = status;
    this.cb.onStatus(status, message, detail);
  }

  private fail(message: string) {
    if (this.status === 'closed' || this.status === 'failed') return;
    if (this.status === 'connected') return this.close(message);
    const detail = this.pc ? this.describe() : undefined;
    this.teardown();
    this.setStatus('failed', message, detail);
  }

  /** e.g. "ice checking · here: 2 mdns, 1 srflx · there: 1 mdns · same router: no" */
  private describe(): string {
    const pc = this.pc!;
    const router = this.sameRouter === null ? '?' : this.sameRouter ? 'yes' : 'no';
    return [
      `ice ${pc.iceConnectionState}`,
      `here: ${describeCandidates(pc.localDescription?.sdp)}`,
      `there: ${describeCandidates(this.remoteSdp)}`,
      `same router: ${router}`,
    ].join(' · ');
  }

  private after(ms: number, fn: () => void) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
    return t;
  }

  private repeat(fn: () => void) {
    fn();
    const i = setInterval(fn, RESEND_MS);
    this.intervals.add(i);
  }

  private stopSignaling() {
    this.intervals.forEach(clearInterval);
    this.intervals.clear();
    const client = this.client;
    this.client = null;
    this.channel = null;
    if (client) void client.removeAllChannels().finally(() => client.realtime.disconnect());
  }

  private teardown() {
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    this.stopSignaling();
    this.dropPeer();
    if (this.incoming) this.emitIn(this.incoming, 'failed');
    this.incoming = null;
    for (const job of this.queue.splice(0)) this.emitOut(job.id, job.file, 0, 'failed');
  }
}
