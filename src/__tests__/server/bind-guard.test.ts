import { describe, expect, it } from 'vitest';
import { AppConfig, loadConfig } from '../../config/index.js';
import { assertSafeBind, isLoopbackHost } from '../../server/auth.js';
import { startServer } from '../../server/index.js';

const base: AppConfig = {
  port: 0,
  host: '127.0.0.1',
  debug: false,
  publicUrl: 'http://localhost:3100',
  model: 'openclaw',
  instances: [{ name: 'default', url: 'http://localhost:18789', token: 't', default: true }],
};

describe('bind guard', () => {
  it('recognises loopback hosts', () => {
    for (const h of ['127.0.0.1', '127.1.2.3', '::1', '[::1]', 'localhost', 'LOCALHOST']) {
      expect(isLoopbackHost(h)).toBe(true);
    }
    for (const h of ['0.0.0.0', '::', '192.168.1.10', 'example.com', '']) {
      expect(isLoopbackHost(h)).toBe(false);
    }
  });

  it('allows loopback without a token', () => {
    expect(() => assertSafeBind(base)).not.toThrow();
  });

  it('refuses a non-loopback bind without a token', () => {
    expect(() => assertSafeBind({ ...base, host: '0.0.0.0' })).toThrow(/A2A_AUTH_TOKEN/);
    expect(() => assertSafeBind({ ...base, host: '192.168.1.10' })).toThrow(/A2A_AUTH_TOKEN/);
  });

  it('allows a non-loopback bind with a token', () => {
    expect(() => assertSafeBind({ ...base, host: '0.0.0.0', authToken: 'secret' })).not.toThrow();
  });

  it('allows a non-loopback bind without a token only on explicit opt-out', () => {
    expect(() =>
      assertSafeBind({ ...base, host: '0.0.0.0', allowUnauthenticated: true })
    ).not.toThrow();
  });

  it('startServer refuses before opening a socket', () => {
    expect(() => startServer({ ...base, host: '0.0.0.0' })).toThrow(/A2A_AUTH_TOKEN/);
  });

  it('defaults to a loopback bind', () => {
    const saved = { ...process.env };
    delete process.env.HOST;
    process.env.OPENCLAW_URL = 'http://localhost:18789';
    try {
      expect(isLoopbackHost(loadConfig().host)).toBe(true);
    } finally {
      process.env = saved;
    }
  });
});
