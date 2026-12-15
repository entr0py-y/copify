import { describe, expect, it } from 'vitest';
import {
  bridgeLink,
  chunkSize,
  createRoomId,
  describeCandidates,
  isLanAddress,
  isValidRoomId,
  lanOnlySdp,
  parseBridgeLink,
  parseBridgeMessage,
  publicIpv4s,
  sharePublicIp,
} from '@/lib/bridge-protocol';

describe('room ids and links', () => {
  it('creates valid, distinct room ids', () => {
    const a = createRoomId();
    const b = createRoomId();
    expect(isValidRoomId(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('round-trips a link', () => {
    const room = createRoomId();
    expect(parseBridgeLink(bridgeLink('https://copify.app', room))).toBe(room);
    expect(parseBridgeLink(`  http://192.168.1.4:3000/?b=${room}  `)).toBe(room);
  });

  it('rejects anything else', () => {
    expect(parseBridgeLink('https://copify.app/?c=ABCD')).toBeNull();
    expect(parseBridgeLink('https://copify.app/?b=short')).toBeNull();
    expect(parseBridgeLink(`javascript:alert(1)//?b=${createRoomId()}`)).toBeNull();
    expect(parseBridgeLink('not a link')).toBeNull();
  });
});

describe('isLanAddress', () => {
  it.each([
    '1f0e2a3b-1234-4c5d-9e8f-0123456789ab.local',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.20',
    '169.254.3.4',
    '127.0.0.1',
    'fe80::1c2b:3aff:fe4d:5e6f',
    'fd12:3456:789a::1',
    '::1',
  ])('accepts %s', (a) => expect(isLanAddress(a)).toBe(true));

  it.each(['8.8.8.8', '172.32.0.1', '100.64.0.1', '2001:db8::1', '2a02:1234::5', 'example.com'])(
    'refuses %s',
    (a) => expect(isLanAddress(a)).toBe(false)
  );
});

describe('lanOnlySdp', () => {
  it('keeps LAN host candidates and drops the rest', () => {
    const sdp = [
      'v=0',
      'a=candidate:1 1 udp 2122260223 abc.local 54321 typ host generation 0',
      'a=candidate:2 1 udp 2122194687 192.168.1.20 54322 typ host generation 0',
      'a=candidate:3 1 udp 2122129151 2a02:1234::5 54323 typ host generation 0',
      'a=candidate:4 1 udp 1686052607 81.2.3.4 54324 typ srflx raddr 192.168.1.20 rport 54322',
      'a=fingerprint:sha-256 AA:BB',
    ].join('\r\n');
    const out = lanOnlySdp(sdp);
    expect(out).toContain('abc.local');
    expect(out).toContain('192.168.1.20 54322 typ host');
    expect(out).not.toContain('2a02:1234::5');
    expect(out).not.toContain('typ srflx');
    expect(out).toContain('a=fingerprint');
  });
});

describe('parseBridgeMessage', () => {
  it('reads valid messages', () => {
    expect(parseBridgeMessage('{"t":"file","id":"a","name":"x.pdf","size":10,"type":"application/pdf"}')).toEqual({
      t: 'file',
      id: 'a',
      name: 'x.pdf',
      size: 10,
      type: 'application/pdf',
    });
    expect(parseBridgeMessage('{"t":"done","id":"a"}')).toEqual({ t: 'done', id: 'a' });
    expect(parseBridgeMessage('{"t":"bye"}')).toEqual({ t: 'bye' });
  });

  it('refuses bad ones', () => {
    expect(parseBridgeMessage('nope')).toBeNull();
    expect(parseBridgeMessage('{"t":"file","id":"a","name":"x","size":-1,"type":""}')).toBeNull();
    expect(parseBridgeMessage('{"t":"file","id":"a","name":"x","size":1.5,"type":""}')).toBeNull();
    expect(parseBridgeMessage('{"t":"other","id":"a"}')).toBeNull();
  });
});

describe('chunkSize', () => {
  it('picks a safe size', () => {
    expect(chunkSize(undefined)).toBe(16 * 1024);
    expect(chunkSize(Infinity)).toBe(256 * 1024);
    expect(chunkSize(262144)).toBe(256 * 1024);
    expect(chunkSize(65536)).toBe(65536);
    expect(chunkSize(16384)).toBe(16384);
  });
});

describe('same-router check', () => {
  const sdp = [
    'a=candidate:1 1 udp 2122260223 abc.local 54321 typ host generation 0',
    'a=candidate:2 1 udp 1686052607 81.2.3.4 54324 typ srflx raddr 0.0.0.0 rport 0',
    'a=candidate:3 1 udp 1686052607 2a02:1234::5 54325 typ srflx raddr :: rport 0',
  ].join('\r\n');

  it('reads public IPv4s', () => {
    expect(publicIpv4s(sdp)).toEqual(['81.2.3.4']);
  });

  it('compares them', () => {
    expect(sharePublicIp(['81.2.3.4'], ['9.9.9.9', '81.2.3.4'])).toBe(true);
    expect(sharePublicIp(['81.2.3.4'], ['9.9.9.9'])).toBe(false);
    expect(sharePublicIp([], [])).toBe(false);
  });

  it('describes candidates', () => {
    expect(describeCandidates(sdp)).toBe('1 mdns, 2 srflx');
    expect(describeCandidates('')).toBe('none');
  });
});
