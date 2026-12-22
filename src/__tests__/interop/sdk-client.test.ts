// Interoperability: the official @a2a-js/sdk client must be able to discover the
// bridge from its Agent Card and exchange messages with it over real HTTP.

import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Role, TaskState } from '@a2a-js/sdk';
import { ClientFactory } from '@a2a-js/sdk/client';
import { createApp } from '../../server/index.js';
import { AppConfig } from '../../config/index.js';

interface SeenRequest {
  gateway: string;
  headers: IncomingMessage['headers'];
  body: any;
}

const seen: SeenRequest[] = [];

function startFakeGateway(name: string): Promise<Server> {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      seen.push({ gateway: name, headers: req.headers, body });
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const piece of ['Hello ', 'from ', name]) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
        }
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'x',
          object: 'chat.completion',
          created: 0,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: `reply from ${name}` },
              finish_reason: 'stop',
            },
          ],
        })
      );
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const urlOf = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

function userMessage(text: string, contextId = '') {
  return {
    messageId: `m-${Math.random()}`,
    contextId,
    taskId: '',
    role: Role.ROLE_USER,
    parts: [
      {
        content: { $case: 'text' as const, value: text },
        metadata: undefined,
        filename: '',
        mediaType: '',
      },
    ],
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
  };
}

describe('official @a2a-js/sdk client interop', () => {
  let prod: Server;
  let staging: Server;
  let bridge: Server;
  let baseUrl: string;

  beforeAll(async () => {
    prod = await startFakeGateway('prod');
    staging = await startFakeGateway('staging');

    // Bind first so the advertised public URL carries the real port.
    const placeholder = createServer();
    await new Promise<void>((r) => placeholder.listen(0, '127.0.0.1', () => r()));
    const port = (placeholder.address() as AddressInfo).port;
    await new Promise<void>((r) => placeholder.close(() => r()));
    baseUrl = `http://127.0.0.1:${port}`;

    const config: AppConfig = {
      port,
      host: '127.0.0.1',
      debug: false,
      publicUrl: baseUrl,
      model: 'openclaw',
      instances: [
        { name: 'prod', url: urlOf(prod), token: 't', default: true },
        { name: 'staging', url: urlOf(staging), token: 't' },
      ],
    };
    const { app } = createApp(config);
    bridge = await new Promise<Server>((resolve) => {
      const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
  });

  afterAll(async () => {
    for (const s of [bridge, prod, staging]) {
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  it('discovers the agent and completes SendMessage', async () => {
    const client = await new ClientFactory().createFromUrl(baseUrl);
    const result: any = await client.sendMessage({
      tenant: '',
      message: userMessage('hi') as any,
      configuration: undefined,
      metadata: undefined,
    });

    expect(result.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(JSON.stringify(result.artifacts)).toContain('reply from prod');
  });

  it('streams SendStreamingMessage to completion', async () => {
    const client = await new ClientFactory().createFromUrl(baseUrl);
    const events: any[] = [];
    for await (const ev of client.sendMessageStream({
      tenant: '',
      message: userMessage('hi') as any,
      configuration: undefined,
      metadata: undefined,
    })) {
      events.push(ev);
    }
    const text = JSON.stringify(events);
    expect(text).toContain('Hello ');
    const last = events[events.length - 1];
    expect(last.payload?.value?.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
  });

  it('routes a tenant-scoped card to that instance', async () => {
    seen.length = 0;
    const client = await new ClientFactory().createFromUrl(
      baseUrl,
      '/.well-known/staging/agent-card.json'
    );
    const result: any = await client.sendMessage({
      tenant: '',
      message: userMessage('hi') as any,
      configuration: undefined,
      metadata: undefined,
    });
    expect(seen.map((s) => s.gateway)).toEqual(['staging']);
    expect(JSON.stringify(result.artifacts)).toContain('reply from staging');
  });

  it('keeps one gateway session per A2A context', async () => {
    seen.length = 0;
    const client = await new ClientFactory().createFromUrl(baseUrl);
    const first: any = await client.sendMessage({
      tenant: '',
      message: userMessage('one') as any,
      configuration: undefined,
      metadata: undefined,
    });
    await client.sendMessage({
      tenant: '',
      message: userMessage('two', first.contextId) as any,
      configuration: undefined,
      metadata: undefined,
    });
    const other: any = await client.sendMessage({
      tenant: '',
      message: userMessage('three') as any,
      configuration: undefined,
      metadata: undefined,
    });

    const keys = seen.map((s) => s.headers['x-openclaw-session-key']);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(other.contextId).not.toBe(first.contextId);
  });
});
