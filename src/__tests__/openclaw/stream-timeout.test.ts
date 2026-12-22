import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExecutionEventBus } from '../../a2a/event-bus.js';
import { OpenClawExecutor, sessionKeyFor } from '../../a2a/executor.js';
import { InMemoryTaskStore } from '../../a2a/task-store.js';
import { Task } from '../../a2a/types/core.js';
import { Role, TaskState } from '../../a2a/types/enums.js';
import { OpenClawClient, OpenClawError } from '../../openclaw/client.js';

const instance = { name: 'test', url: 'http://localhost:18789', token: 't', default: true };

/** SSE response that sends one chunk and then stalls until the request is aborted. */
function stallingFetch() {
  return vi.fn((_url: string, opts: { signal: AbortSignal }) => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n\n`
          )
        );
        opts.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          controller.error(err);
        });
      },
    });
    return Promise.resolve(
      new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    );
  });
}

describe('stream timeout', () => {
  afterEach(() => vi.restoreAllMocks());

  it('chatStream throws on timeout instead of ending quietly', async () => {
    vi.stubGlobal('fetch', stallingFetch());
    const client = new OpenClawClient(instance, 50);
    const chunks: string[] = [];
    await expect(
      (async () => {
        for await (const c of client.chatStream('hi')) chunks.push(c);
      })()
    ).rejects.toBeInstanceOf(OpenClawError);
    expect(chunks).toEqual(['partial']);
  });

  it('chatStream still ends quietly when the caller aborts', async () => {
    vi.stubGlobal('fetch', stallingFetch());
    const client = new OpenClawClient(instance, 5_000);
    const ac = new AbortController();
    const chunks: string[] = [];
    for await (const c of client.chatStream('hi', ac.signal)) {
      chunks.push(c);
      ac.abort();
    }
    expect(chunks).toEqual(['partial']);
  });

  it('executor marks a timed-out streaming task FAILED, not COMPLETED', async () => {
    vi.stubGlobal('fetch', stallingFetch());
    const store = new InMemoryTaskStore();
    const config = {
      port: 0,
      host: '127.0.0.1',
      debug: false,
      publicUrl: 'http://x',
      model: 'm',
      instances: [instance],
    };
    const executor = new OpenClawExecutor(config, store);
    (executor as any).clients.set('test', new OpenClawClient(instance, 50));

    const task: Task = {
      id: 'task-1',
      contextId: 'ctx-1',
      status: { state: TaskState.SUBMITTED, timestamp: new Date().toISOString() },
      history: [],
    };
    store.set(task);
    const bus = new ExecutionEventBus();
    const states: string[] = [];
    bus.on((e) => {
      if (e.statusUpdate) states.push(e.statusUpdate.status.state);
    });

    await executor.executeStreaming(
      {
        task,
        contextId: 'ctx-1',
        userMessage: { messageId: 'm', role: Role.USER, parts: [{ text: 'hi' }] },
      },
      bus
    );

    expect(states).not.toContain(TaskState.COMPLETED);
    expect(states[states.length - 1]).toBe(TaskState.FAILED);
    expect(store.get('task-1')?.status.state).toBe(TaskState.FAILED);
  });
});

describe('sessionKeyFor', () => {
  it('is stable per context and distinct across contexts', () => {
    expect(sessionKeyFor('abc-123')).toBe('a2a:abc-123');
    expect(sessionKeyFor('abc-123')).not.toBe(sessionKeyFor('abc-124'));
  });

  it('never yields a value that is unsafe as an HTTP header', () => {
    for (const ctx of ['příprava', 'a\r\nX-Injected: 1', 'x'.repeat(500), '']) {
      const key = sessionKeyFor(ctx);
      expect(key).toMatch(/^a2a:[A-Za-z0-9._:-]{1,128}$/);
      expect(() => new Headers({ 'x-openclaw-session-key': key })).not.toThrow();
    }
  });
});
