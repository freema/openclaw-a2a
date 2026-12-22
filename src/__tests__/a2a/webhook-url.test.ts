import { describe, it, expect } from 'vitest';
import { assertSafeWebhookUrl } from '../../a2a/webhook-url.js';

describe('assertSafeWebhookUrl', () => {
  it('allows public http(s) hosts', () => {
    expect(() => assertSafeWebhookUrl('https://hooks.example.com/x')).not.toThrow();
    expect(() => assertSafeWebhookUrl('http://callback.example.com')).not.toThrow();
  });

  it('rejects non-http(s) schemes', () => {
    expect(() => assertSafeWebhookUrl('file:///etc/passwd')).toThrow();
    expect(() => assertSafeWebhookUrl('ftp://example.com')).toThrow();
  });

  it('rejects loopback and localhost', () => {
    expect(() => assertSafeWebhookUrl('http://127.0.0.1/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://localhost/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://[::1]/x')).toThrow();
  });

  it('rejects private and link-local ranges', () => {
    expect(() => assertSafeWebhookUrl('http://10.0.0.5/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://192.168.1.1/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://172.16.0.1/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://169.254.169.254/latest/meta-data/')).toThrow();
  });

  it('rejects invalid URLs', () => {
    expect(() => assertSafeWebhookUrl('not a url')).toThrow();
  });

  it('allowlist permits listed hosts and rejects others (even public ones)', () => {
    const allow = ['hooks.internal'];
    expect(() => assertSafeWebhookUrl('http://hooks.internal/x', allow)).not.toThrow();
    expect(() => assertSafeWebhookUrl('https://hooks.example.com/x', allow)).toThrow();
  });

  it('allowlist can permit an otherwise-blocked internal host', () => {
    expect(() => assertSafeWebhookUrl('http://10.1.2.3/x', ['10.1.2.3'])).not.toThrow();
  });

  it('rejects IPv4-mapped IPv6 forms of blocked addresses', () => {
    expect(() => assertSafeWebhookUrl('http://[::ffff:127.0.0.1]/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://[::ffff:7f00:1]/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://[::ffff:169.254.169.254]/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://[::ffff:10.0.0.1]/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://[64:ff9b::7f00:1]/x')).toThrow();
  });

  it('rejects carrier-grade NAT, metadata and other reserved IPv4 ranges', () => {
    expect(() => assertSafeWebhookUrl('http://100.100.100.200/latest/meta-data/')).toThrow();
    expect(() => assertSafeWebhookUrl('http://100.64.0.1/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://198.18.0.1/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://192.0.0.1/x')).toThrow();
  });

  it('rejects the whole IPv6 link-local, unique-local and multicast ranges', () => {
    expect(() => assertSafeWebhookUrl('http://[fe80::1]/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://[febf::1]/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://[fd00::1]/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://[ff02::1]/x')).toThrow();
  });

  it('ignores a trailing dot on the hostname', () => {
    expect(() => assertSafeWebhookUrl('http://localhost./x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://foo.localhost./x')).toThrow();
    expect(() =>
      assertSafeWebhookUrl('http://hooks.internal./x', ['hooks.internal'])
    ).not.toThrow();
  });

  it('rejects alternative spellings of loopback', () => {
    expect(() => assertSafeWebhookUrl('http://2130706433/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://0x7f.1/x')).toThrow();
    expect(() => assertSafeWebhookUrl('http://0.0.0.0/x')).toThrow();
  });

  it('still allows ordinary public addresses', () => {
    expect(() => assertSafeWebhookUrl('http://93.184.216.34/x')).not.toThrow();
    expect(() => assertSafeWebhookUrl('http://[2606:2800:220:1::1]/x')).not.toThrow();
    expect(() => assertSafeWebhookUrl('https://hooks.example.com./x')).not.toThrow();
  });
});
