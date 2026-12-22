import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExecutionEventBus } from '../../a2a/event-bus.js';
import { PushNotificationSender } from '../../a2a/push-sender.js';
import { InMemoryPushNotificationStore } from '../../a2a/push-store.js';
import { TaskState } from '../../a2a/types/enums.js';

describe('push delivery and redirects', () => {
  let target: Server;
  let redirector: Server;
  let targetHits = 0;
  let redirectorHits = 0;

  beforeAll(async () => {
    target = createServer((_req, res) => {
      targetHits++;
      res.end('ok');
    });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
    const targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/internal`;
    redirector = createServer((_req, res) => {
      redirectorHits++;
      res.writeHead(307, { Location: targetUrl });
      res.end();
    });
    await new Promise<void>((r) => redirector.listen(0, '127.0.0.1', () => r()));
  });

  afterAll(async () => {
    await new Promise<void>((r) => target.close(() => r()));
    await new Promise<void>((r) => redirector.close(() => r()));
  });

  it('does not follow a redirect returned by the webhook', async () => {
    const store = new InMemoryPushNotificationStore();
    const sender = new PushNotificationSender(store);
    const bus = new ExecutionEventBus();
    store.create('task-1', {
      url: `http://127.0.0.1:${(redirector.address() as AddressInfo).port}/hook`,
      token: 'secret',
    } as any);
    sender.attach('task-1', bus);

    bus.publish({
      statusUpdate: {
        taskId: 'task-1',
        contextId: 'ctx',
        status: { state: TaskState.COMPLETED, timestamp: new Date().toISOString() },
      },
    });
    await new Promise((r) => setTimeout(r, 300));

    expect(redirectorHits).toBe(1);
    expect(targetHits).toBe(0);
  });
});
