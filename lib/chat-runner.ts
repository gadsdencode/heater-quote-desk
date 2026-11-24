import "server-only";
import {
  AgentRunner,
  ThreadAccessDeniedError,
  ThreadAlreadyRunningError,
  finalizeRunEvents,
  ɵresolveThreadOwner,
  type AgentRunnerConnectRequest,
  type AgentRunnerIsRunningRequest,
  type AgentRunnerRunRequest,
  type AgentRunnerStopRequest,
  type LocalThreadEndpointScope,
  type ThreadOwnershipRunner,
} from "@copilotkit/runtime/v2";
import {
  EventType,
  compactEvents,
  type AbstractAgent,
  type BaseEvent,
  type Message,
} from "@ag-ui/client";
import { ReplaySubject, type Observable } from "rxjs";
import { z } from "zod";
import {
  commitChatRun,
  getChatRun,
  getChatThread,
  getLatestChatRunId,
  mergeChatMessages,
  Problem,
  quoteExists,
  verifyChatStorageReady,
  type ChatRunStatus,
} from "./store";

const uuidSchema = z.string().uuid();
const SYNTHETIC_TOOL_PREFIX = "__synthetic_superseded_";

type ActiveRun = {
  threadId: string;
  ownerId: string;
  runId: string;
  agent: AbstractAgent;
  subject: ReplaySubject<BaseEvent>;
  stopRequested: boolean;
};

const runnerGlobals = globalThis as typeof globalThis & {
  quoteActiveChatRuns?: Map<string, ActiveRun>;
};

const activeRuns = (runnerGlobals.quoteActiveChatRuns ??= new Map());

function isTerminalEvent(event: BaseEvent): boolean {
  return (
    event.type === EventType.RUN_FINISHED || event.type === EventType.RUN_ERROR
  );
}

function isPlaceholderToolContent(content: unknown): boolean {
  const text = typeof content === "string" ? content : "";
  return (
    text === "Forwarded to client" ||
    text === '"Forwarded to client"' ||
    text.includes("__copilotkit_forwarded_to_client__")
  );
}

function collectEmittedMessageIds(events: BaseEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const event of events) {
    const rec = event as Record<string, unknown>;
    if (typeof rec.messageId === "string") ids.add(rec.messageId);
    if (typeof rec.parentMessageId === "string") ids.add(rec.parentMessageId);
  }
  return ids;
}

/**
 * Ensures the outbound LLM conversation satisfies Chat Completions tool-call
 * ordering: if an earlier assistant message (before the latest user message)
 * contains a tool call without a matching tool result (for example, a stale or
 * unanswered review_part card after the owner moved on), inserts a synthetic
 * tool result strictly for the outbound model call. Synthetic results are never
 * persisted to the transcript.
 */
function sanitizeMessagesForModel(messages: Message[]): Message[] {
  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      lastUserIndex = i;
      break;
    }
  }
  if (lastUserIndex <= 0) return messages;

  const answeredToolCallIds = new Set<string>();
  for (const msg of messages) {
    if (
      msg.role === "tool" &&
      typeof msg.toolCallId === "string" &&
      !isPlaceholderToolContent(msg.content)
    ) {
      answeredToolCallIds.add(msg.toolCallId);
    }
  }

  const sanitized: Message[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    sanitized.push(msg);
    if (
      i < lastUserIndex &&
      msg.role === "assistant" &&
      Array.isArray(msg.toolCalls) &&
      msg.toolCalls.length > 0
    ) {
      for (const tc of msg.toolCalls) {
        if (tc.id && !answeredToolCallIds.has(tc.id)) {
          sanitized.push({
            id: SYNTHETIC_TOOL_PREFIX + tc.id,
            role: "tool",
            toolCallId: tc.id,
            content: JSON.stringify({ status: "superseded" }),
          });
          answeredToolCallIds.add(tc.id);
        }
      }
    }
  }
  return sanitized;
}

function hasCompleteAssistantTextForStoppedRun(
  deltaMessages: Message[],
  emittedIds: Set<string>,
): boolean {
  const newAssistant = deltaMessages.filter(
    (m): m is Extract<Message, { role: "assistant" }> =>
      m.role === "assistant" && emittedIds.has(m.id),
  );
  if (!newAssistant.length) return false;
  return newAssistant.every((m) => {
    const hasTools = Array.isArray(m.toolCalls) && m.toolCalls.length > 0;
    const text = typeof m.content === "string" ? m.content.trim() : "";
    return !hasTools && text.length > 0;
  });
}

export type DurableQuoteAgentRunnerOptions = {
  canPersistThread?: (threadId: string) => Promise<boolean>;
  customerSafeErrors?: boolean;
};

export class DurableQuoteAgentRunner
  extends AgentRunner
  implements ThreadOwnershipRunner
{
  private readonly canPersistThread: (threadId: string) => Promise<boolean>;
  private readonly customerSafeErrors: boolean;

  constructor(options: DurableQuoteAgentRunnerOptions = {}) {
    super();
    this.canPersistThread = options.canPersistThread ?? quoteExists;
    this.customerSafeErrors = Boolean(options.customerSafeErrors);
  }
  async isThreadAccessible(
    threadId: string,
    scope: LocalThreadEndpointScope,
  ): Promise<boolean> {
    const owner = ɵresolveThreadOwner(scope.ownerId);
    const active = activeRuns.get(threadId);
    if (active && active.ownerId !== owner) return false;
    await verifyChatStorageReady();
    if (!uuidSchema.safeParse(threadId).success) return true;
    const stored = await getChatThread(threadId);
    if (!stored) return true;
    return stored.ownerId === owner;
  }

  run(request: AgentRunnerRunRequest): Observable<BaseEvent> {
    const owner = ɵresolveThreadOwner(request.ownerId);
    const existingActive = activeRuns.get(request.threadId);
    if (existingActive) {
      if (existingActive.ownerId !== owner) {
        throw new ThreadAccessDeniedError();
      }
      throw new ThreadAlreadyRunningError();
    }

    const runSubject = new ReplaySubject<BaseEvent>(Infinity);
    const activeSubject = new ReplaySubject<BaseEvent>(Infinity);
    const active: ActiveRun = {
      threadId: request.threadId,
      ownerId: owner,
      runId: request.input.runId,
      agent: request.agent,
      subject: activeSubject,
      stopRequested: false,
    };
    activeRuns.set(request.threadId, active);

    const emit = (event: BaseEvent) => {
      runSubject.next(event);
      activeSubject.next(event);
    };

    const cleanupActive = () => {
      if (activeRuns.get(request.threadId) === active) {
        activeRuns.delete(request.threadId);
      }
    };

    const executeRun = async () => {
      const isValidUuid = uuidSchema.safeParse(request.threadId).success;
      const agentId = request.agent.agentId ?? "default";

      await verifyChatStorageReady();

      const stored = isValidUuid ? await getChatThread(request.threadId) : null;
      if (stored && stored.ownerId !== owner) {
        throw new ThreadAccessDeniedError();
      }

      // Idempotent retry: if this exact runId already committed, replay stored snapshot
      // without invoking the model a second time.
      if (isValidUuid) {
        const alreadyCommitted = await getChatRun(
          request.threadId,
          request.input.runId,
        );
        if (alreadyCommitted && stored) {
          emit({
            type: EventType.RUN_STARTED,
            threadId: request.threadId,
            runId: request.input.runId,
          });
          emit({
            type: EventType.MESSAGES_SNAPSHOT,
            messages: stored.messages,
          });
          emit({
            type: EventType.RUN_FINISHED,
            threadId: request.threadId,
            runId: request.input.runId,
          });
          return;
        }
      }

      const storedMessages = stored?.messages ?? [];
      const incomingMessages = request.input.messages ?? [];
      const storedIds = new Set(storedMessages.map((m) => m.id));
      const incomingIds = new Set(incomingMessages.map((m) => m.id));
      const hadServerOnlyMessages = storedMessages.some(
        (m) => !incomingIds.has(m.id),
      );

      const mergedBaseMessages = mergeChatMessages(
        storedMessages,
        incomingMessages,
      );
      const modelInputMessages = sanitizeMessagesForModel(mergedBaseMessages);

      request.agent.setMessages(modelInputMessages);
      const runInput = {
        ...request.input,
        messages: modelInputMessages,
      };

      const currentRunEvents: BaseEvent[] = [];
      let heldTerminalEvent: BaseEvent | null = null;
      let runFailedError: unknown = null;

      try {
        await request.agent.runAgent(runInput, {
          onEvent: ({ event }) => {
            currentRunEvents.push(event);
            if (isTerminalEvent(event)) {
              heldTerminalEvent = event;
              return;
            }
            emit(event);
          },
        });
      } catch (err) {
        runFailedError = err;
      }

      const emittedIds = collectEmittedMessageIds(currentRunEvents);
      const producedMessages = (
        Array.isArray(request.agent.messages) ? request.agent.messages : []
      ).filter((m) => !m.id.startsWith(SYNTHETIC_TOOL_PREFIX));

      const deltaMessages: Message[] = [];
      for (const m of incomingMessages) {
        if (!storedIds.has(m.id)) deltaMessages.push(m);
      }
      for (const m of producedMessages) {
        if (!storedIds.has(m.id) || emittedIds.has(m.id)) {
          if (!deltaMessages.some((d) => d.id === m.id)) {
            deltaMessages.push(m);
          }
        }
      }

      const hadRunErrorEvent =
        heldTerminalEvent !== null &&
        (heldTerminalEvent as BaseEvent).type === EventType.RUN_ERROR;
      const runErrored = runFailedError !== null || hadRunErrorEvent;

      if (active.stopRequested) {
        const appended = finalizeRunEvents(currentRunEvents, {
          stopRequested: true,
          protocolVersion: request.input.protocolVersion,
        });
        const shouldPersistPartial =
          isValidUuid &&
          hasCompleteAssistantTextForStoppedRun(deltaMessages, emittedIds) &&
          (await this.canPersistThread(request.threadId));
        if (shouldPersistPartial) {
          const parentRunId = await getLatestChatRunId(request.threadId);
          await commitChatRun({
            threadId: request.threadId,
            ownerId: owner,
            agentId,
            runId: request.input.runId,
            parentRunId,
            status: "interrupted",
            events: compactEvents(currentRunEvents),
            deltaMessages,
            emittedMessageIds: emittedIds,
          });
        }
        for (const ev of appended) emit(ev);
        if (!appended.some(isTerminalEvent) && heldTerminalEvent) {
          emit(heldTerminalEvent);
        }
        return;
      }

      if (runErrored) {
        const heldRec = heldTerminalEvent as Record<string, unknown> | null;
        const message = this.customerSafeErrors
          ? "The assistant could not respond right now. You can continue entering your details directly and submit your request."
          : runFailedError instanceof Error
            ? runFailedError.message
            : heldRec && typeof heldRec.message === "string"
              ? heldRec.message
              : "The model server could not complete this request.";
        const appended = finalizeRunEvents(currentRunEvents, {
          stopRequested: false,
          protocolVersion: request.input.protocolVersion,
          interruptionMessage: message,
        });
        for (const ev of appended) emit(ev);
        if (!appended.some(isTerminalEvent)) {
          if (heldTerminalEvent) emit(heldTerminalEvent);
          else {
            emit({
              type: EventType.RUN_ERROR,
              message,
            });
          }
        }
        return;
      }

      // Normal completed run: persist durably BEFORE emitting RUN_FINISHED.
      const appended = finalizeRunEvents(currentRunEvents, {
        stopRequested: false,
        protocolVersion: request.input.protocolVersion,
      });
      const compactedEvents = compactEvents(currentRunEvents);

      let syncedMessages: Message[] | null = null;
      const shouldPersist =
        isValidUuid && (await this.canPersistThread(request.threadId));

      if (shouldPersist) {
        try {
          const parentRunId = await getLatestChatRunId(request.threadId);
          const status: ChatRunStatus = "completed";
          const committed = await commitChatRun({
            threadId: request.threadId,
            ownerId: owner,
            agentId,
            runId: request.input.runId,
            parentRunId,
            status,
            events: compactedEvents,
            deltaMessages,
            emittedMessageIds: emittedIds,
          });
          if (
            hadServerOnlyMessages ||
            committed.messages.length > producedMessages.length
          ) {
            syncedMessages = committed.messages;
          }
        } catch (persistErr) {
          console.error(
            "Quote Desk chat persistence error:",
            persistErr instanceof Error ? persistErr.name : "Unexpected error",
          );
          emit({
            type: EventType.RUN_ERROR,
            message: this.customerSafeErrors
              ? "We could not save this message right now. Your details are still here — please try again."
              : "Could not save this conversation to database storage. Your unsent message has been preserved so you can retry.",
            code: "PERSISTENCE_FAILED",
          });
          return;
        }
      }

      if (syncedMessages) {
        emit({
          type: EventType.MESSAGES_SNAPSHOT,
          messages: syncedMessages,
        });
      }

      for (const ev of appended) {
        if (!isTerminalEvent(ev)) emit(ev);
      }

      const terminalFromAppended = appended.find(isTerminalEvent);
      if (terminalFromAppended) {
        emit(terminalFromAppended);
      } else if (heldTerminalEvent) {
        emit(heldTerminalEvent);
      } else {
        emit({
          type: EventType.RUN_FINISHED,
          threadId: request.threadId,
          runId: request.input.runId,
        });
      }
    };

    executeRun()
      .catch((error) => {
        if (error instanceof ThreadAccessDeniedError) {
          runSubject.error(error);
          activeSubject.error(error);
          return;
        }
        const message = this.customerSafeErrors
          ? "Could not save or complete this message right now. Your request details are safe — please retry or use the form."
          : error instanceof Problem
            ? error.message
            : "Could not complete or save this conversation turn.";
        const code =
          error instanceof Problem && error.status === 503
            ? "STORAGE_UNAVAILABLE"
            : "PERSISTENCE_FAILED";
        emit({
          type: EventType.RUN_ERROR,
          message,
          code,
        });
      })
      .finally(() => {
        cleanupActive();
        runSubject.complete();
        activeSubject.complete();
      });

    return runSubject.asObservable();
  }

  connect(request: AgentRunnerConnectRequest): Observable<BaseEvent> {
    const owner = ɵresolveThreadOwner(request.ownerId);
    const connectionSubject = new ReplaySubject<BaseEvent>(Infinity);

    (async () => {
      await verifyChatStorageReady();
      const isValidUuid = uuidSchema.safeParse(request.threadId).success;
      const stored = isValidUuid ? await getChatThread(request.threadId) : null;

      if (stored && stored.ownerId !== owner) {
        connectionSubject.complete();
        return;
      }

      const active = activeRuns.get(request.threadId);
      const visibleActive = active && active.ownerId === owner ? active : null;

      if ((!stored || stored.messages.length === 0) && !visibleActive) {
        // Distinct "no conversation yet" case: complete cleanly with 0 events.
        connectionSubject.complete();
        return;
      }

      const persistedIds = new Set<string>();
      if (stored && stored.messages.length > 0) {
        const lastRunId =
          (await getLatestChatRunId(request.threadId)) ??
          "restored-" + request.threadId;
        for (const m of stored.messages) {
          if (m.id) persistedIds.add(m.id);
        }
        connectionSubject.next({
          type: EventType.RUN_STARTED,
          threadId: request.threadId,
          runId: lastRunId,
        });
        connectionSubject.next({
          type: EventType.MESSAGES_SNAPSHOT,
          messages: [],
        });
        connectionSubject.next({
          type: EventType.MESSAGES_SNAPSHOT,
          messages: stored.messages,
        });
        connectionSubject.next({
          type: EventType.RUN_FINISHED,
          threadId: request.threadId,
          runId: lastRunId,
        });
        if (!visibleActive) {
          connectionSubject.complete();
          return;
        }
      }

      if (visibleActive) {
        visibleActive.subject.subscribe({
          next: (event: BaseEvent) => {
            const rec = event as Record<string, unknown>;
            if (
              typeof rec.messageId === "string" &&
              persistedIds.has(rec.messageId)
            ) {
              return;
            }
            connectionSubject.next(event);
          },
          complete: () => connectionSubject.complete(),
          error: (err: unknown) => connectionSubject.error(err),
        });
      } else {
        connectionSubject.complete();
      }
    })().catch((err) => {
      connectionSubject.error(err);
    });

    return connectionSubject.asObservable();
  }

  async isRunning(request: AgentRunnerIsRunningRequest): Promise<boolean> {
    const owner = ɵresolveThreadOwner(request.ownerId);
    const active = activeRuns.get(request.threadId);
    return Boolean(active && active.ownerId === owner && !active.stopRequested);
  }

  async stop(request: AgentRunnerStopRequest): Promise<boolean | undefined> {
    const owner = ɵresolveThreadOwner(request.ownerId);
    const active = activeRuns.get(request.threadId);
    if (!active || active.ownerId !== owner) return false;
    if (request.runId !== undefined && active.runId !== request.runId) {
      return false;
    }
    if (active.stopRequested) return false;
    active.stopRequested = true;
    try {
      active.agent.abortRun();
      return true;
    } catch (error) {
      console.error("Quote Desk failed to abort agent run:", error);
      active.stopRequested = false;
      return false;
    }
  }
}
