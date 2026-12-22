// OpenClaw Executor — core task logic for A2A v1.0

import { createHash } from 'node:crypto';
import { v4 as uuid } from 'uuid';
import {
  AppConfig,
  getDefaultInstance,
  getInstanceByName,
  InstanceConfig,
} from '../config/index.js';
import { OpenClawClient, OpenClawError } from '../openclaw/client.js';
import { logDebug, logError } from '../utils/logger.js';
import { A2AError, A2A_ERROR_CODES } from './errors.js';
import { ExecutionEventBus } from './event-bus.js';
import { InMemoryTaskStore } from './task-store.js';
import { Artifact, Task, Message, TaskStatus } from './types/core.js';
import { TaskState, Role } from './types/enums.js';

const HEARTBEAT_INTERVAL = 15_000;

/**
 * Gateway session key for an A2A context, so follow-up messages in the same
 * context continue the same OpenClaw conversation. contextId is client-supplied:
 * anything that is not a short, header-safe token is replaced by its hash.
 */
export function sessionKeyFor(contextId: string): string {
  const safe = /^[A-Za-z0-9._:-]{1,128}$/.test(contextId)
    ? contextId
    : createHash('sha256').update(contextId).digest('hex');
  return `a2a:${safe}`;
}

export interface RequestContext {
  task: Task;
  contextId: string;
  userMessage: Message;
  /** Tenant from the request params (tenant-scoped Agent Card). */
  tenant?: string;
}

export class OpenClawExecutor {
  private clients = new Map<string, OpenClawClient>();
  private canceledTasks = new Set<string>();

  constructor(
    private config: AppConfig,
    private taskStore: InMemoryTaskStore
  ) {}

  private getClient(instance: InstanceConfig): OpenClawClient {
    let client = this.clients.get(instance.name);
    if (!client) {
      client = new OpenClawClient(instance, undefined, this.config.model);
      this.clients.set(instance.name, client);
    }
    return client;
  }

  /** Explicit per-message `metadata.instance` wins over the request-level tenant. */
  private resolveInstance(metadata?: Record<string, unknown>, tenant?: string): InstanceConfig {
    const instanceName = (metadata?.instance as string | undefined) || tenant;
    if (instanceName) {
      const inst = getInstanceByName(this.config, instanceName);
      if (!inst) {
        throw new A2AError(A2A_ERROR_CODES.INVALID_PARAMS, `Unknown instance: "${instanceName}"`);
      }
      return inst;
    }
    return getDefaultInstance(this.config);
  }

  private extractText(message: Message): string {
    return message.parts
      .filter((p) => p.text !== undefined)
      .map((p) => p.text!)
      .join('\n');
  }

  cancelTask(taskId: string): void {
    this.canceledTasks.add(taskId);
  }

  isCanceled(taskId: string): boolean {
    return this.canceledTasks.has(taskId);
  }

  async execute(context: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    const { task, contextId, userMessage } = context;
    const text = this.extractText(userMessage);

    if (!text) {
      this.publishFailed(eventBus, task.id, contextId, 'Empty message — no text parts found');
      return;
    }

    if (this.isCanceled(task.id)) {
      this.publishCanceled(eventBus, task.id, contextId);
      return;
    }

    try {
      const instance = this.resolveInstance(userMessage.metadata, context.tenant);
      const client = this.getClient(instance);

      // Publish WORKING
      this.publishStatus(eventBus, task.id, contextId, TaskState.WORKING);

      // Call OpenClaw (sync)
      const response = await client.chat(text, { sessionKey: sessionKeyFor(contextId) });
      const content = response.choices[0]?.message?.content ?? '';

      if (this.isCanceled(task.id)) {
        this.publishCanceled(eventBus, task.id, contextId);
        return;
      }

      // Experimental: relay this answer to a second instance (sync, one-hop)
      const artifact = await this.maybeRelay(userMessage.metadata, instance, content);

      // Publish artifact
      eventBus.publish({ artifactUpdate: { taskId: task.id, contextId, artifact } });

      // Update task in store
      task.artifacts = [artifact];

      // Multi-turn: detect if input is required (skipped for relayed responses)
      if (!artifact.metadata?.relay && this.isInputRequired(content)) {
        this.publishStatus(eventBus, task.id, contextId, TaskState.INPUT_REQUIRED, {
          messageId: uuid(),
          role: Role.AGENT,
          parts: [{ text: content }],
        });
        task.status = { state: TaskState.INPUT_REQUIRED, timestamp: new Date().toISOString() };
        this.taskStore.set(task);
        return;
      }

      // Publish COMPLETED
      this.publishStatus(eventBus, task.id, contextId, TaskState.COMPLETED);
      task.status = { state: TaskState.COMPLETED, timestamp: new Date().toISOString() };
      this.taskStore.set(task);
    } catch (e: any) {
      logError('Executor error', e, { taskId: task.id });
      const msg = e instanceof OpenClawError ? e.message : 'Internal execution error';
      this.publishFailed(eventBus, task.id, contextId, msg);
      task.status = { state: TaskState.FAILED, timestamp: new Date().toISOString() };
      this.taskStore.set(task);
    } finally {
      eventBus.finish();
    }
  }

  async executeStreaming(context: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    const { task, contextId, userMessage } = context;
    const text = this.extractText(userMessage);

    if (!text) {
      this.publishFailed(eventBus, task.id, contextId, 'Empty message — no text parts found');
      eventBus.finish();
      return;
    }

    if (this.isCanceled(task.id)) {
      this.publishCanceled(eventBus, task.id, contextId);
      eventBus.finish();
      return;
    }

    const abortController = new AbortController();

    // Heartbeat — keep SSE alive
    const heartbeat = setInterval(() => {
      if (!eventBus.finished) {
        this.publishStatus(eventBus, task.id, contextId, TaskState.WORKING);
      }
    }, HEARTBEAT_INTERVAL);

    try {
      const instance = this.resolveInstance(userMessage.metadata, context.tenant);
      const client = this.getClient(instance);

      // Publish WORKING
      this.publishStatus(eventBus, task.id, contextId, TaskState.WORKING);

      const artifactId = uuid();
      let fullContent = '';

      for await (const chunk of client.chatStream(text, abortController.signal, {
        sessionKey: sessionKeyFor(contextId),
      })) {
        if (this.isCanceled(task.id)) {
          abortController.abort();
          this.publishCanceled(eventBus, task.id, contextId);
          break;
        }

        fullContent += chunk;
        eventBus.publish({
          artifactUpdate: {
            taskId: task.id,
            contextId,
            artifact: { artifactId, parts: [{ text: chunk }] },
            append: true,
          },
        });
      }

      if (!this.isCanceled(task.id)) {
        // Final chunk marker
        eventBus.publish({
          artifactUpdate: {
            taskId: task.id,
            contextId,
            artifact: { artifactId, parts: [{ text: '' }] },
            lastChunk: true,
          },
        });

        // Update task
        task.artifacts = [{ artifactId, parts: [{ text: fullContent }] }];

        // Multi-turn: detect if input is required
        if (this.isInputRequired(fullContent)) {
          this.publishStatus(eventBus, task.id, contextId, TaskState.INPUT_REQUIRED, {
            messageId: uuid(),
            role: Role.AGENT,
            parts: [{ text: fullContent }],
          });
          task.status = { state: TaskState.INPUT_REQUIRED, timestamp: new Date().toISOString() };
          this.taskStore.set(task);
        } else {
          this.publishStatus(eventBus, task.id, contextId, TaskState.COMPLETED);
          task.status = { state: TaskState.COMPLETED, timestamp: new Date().toISOString() };
          this.taskStore.set(task);
        }
      }
    } catch (e: any) {
      logError('Streaming executor error', e, { taskId: task.id });
      const msg = e instanceof OpenClawError ? e.message : 'Internal execution error';
      this.publishFailed(eventBus, task.id, contextId, msg);
      task.status = { state: TaskState.FAILED, timestamp: new Date().toISOString() };
      this.taskStore.set(task);
    } finally {
      clearInterval(heartbeat);
      eventBus.finish();
    }
  }

  /**
   * [EXPERIMENTAL] Agent-to-agent relay. When the message carries
   * `metadata.relay = "<instance>"`, the answer from the source instance is fed
   * as input to the target instance and both replies are returned as one
   * artifact. Sync-only, one hop (the inner call uses the raw client, so it
   * cannot recurse). If the target fails, the source answer is returned alone.
   */
  private async maybeRelay(
    metadata: Record<string, unknown> | undefined,
    sourceInstance: InstanceConfig,
    content: string
  ): Promise<Artifact> {
    const artifactId = uuid();
    const relayTarget = metadata?.relay as string | undefined;
    if (!relayTarget) {
      return { artifactId, parts: [{ text: content }] };
    }

    const target = getInstanceByName(this.config, relayTarget);
    if (!target) {
      throw new A2AError(
        A2A_ERROR_CODES.INVALID_PARAMS,
        `Unknown relay instance: "${relayTarget}"`
      );
    }

    const relayPrompt = (metadata?.relayPrompt as string | undefined) ?? content;
    logDebug('[EXPERIMENTAL] relaying answer to second instance', {
      from: sourceInstance.name,
      to: target.name,
    });

    try {
      const relayResponse = await this.getClient(target).chat(relayPrompt);
      const relayContent = relayResponse.choices[0]?.message?.content ?? '';
      return {
        artifactId,
        parts: [{ text: content }, { text: relayContent }],
        metadata: { relay: { from: sourceInstance.name, to: target.name } },
      };
    } catch (e) {
      logError('[EXPERIMENTAL] relay target failed', e, { to: target.name });
      return {
        artifactId,
        parts: [{ text: content }],
        metadata: { relay: { from: sourceInstance.name, to: target.name, error: true } },
      };
    }
  }

  // Multi-turn detection heuristic
  // Returns true if the response indicates more user input is needed
  isInputRequired(content: string): boolean {
    if (!content) return false;

    // Check for explicit markers (can be set by OpenClaw prompt engineering)
    if (content.includes('[INPUT_REQUIRED]') || content.includes('[NEEDS_INPUT]')) {
      return false; // placeholder — enable when OpenClaw supports markers
    }

    // Question-mark heuristic: if response ends with a question
    const trimmed = content.trim();
    const lastSentence =
      trimmed
        .split(/[.!]\s/)
        .pop()
        ?.trim() ?? '';
    if (lastSentence.endsWith('?') && trimmed.length < 500) {
      // Short responses ending with a question likely need input
      // Long responses (>500 chars) with a trailing question are likely just conversational
      return false; // conservative default — enable via env var in future
    }

    return false;
  }

  private publishStatus(
    eventBus: ExecutionEventBus,
    taskId: string,
    contextId: string,
    state: TaskState,
    message?: Message
  ) {
    const status: TaskStatus = {
      state,
      timestamp: new Date().toISOString(),
      ...(message ? { message } : {}),
    };
    eventBus.publish({ statusUpdate: { taskId, contextId, status } });
    logDebug('Status update', { taskId, state });
  }

  private publishFailed(
    eventBus: ExecutionEventBus,
    taskId: string,
    contextId: string,
    errorMsg: string
  ) {
    this.publishStatus(eventBus, taskId, contextId, TaskState.FAILED, {
      messageId: uuid(),
      role: Role.AGENT,
      parts: [{ text: errorMsg }],
    });
  }

  private publishCanceled(eventBus: ExecutionEventBus, taskId: string, contextId: string) {
    this.publishStatus(eventBus, taskId, contextId, TaskState.CANCELED);
    const task = this.taskStore.get(taskId);
    if (task) {
      task.status = { state: TaskState.CANCELED, timestamp: new Date().toISOString() };
      this.taskStore.set(task);
    }
    this.canceledTasks.delete(taskId);
  }
}
