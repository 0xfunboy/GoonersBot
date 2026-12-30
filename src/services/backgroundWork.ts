import type { Api } from 'grammy';
import type { Services } from './index.js';
import type { ChatContext } from '../domain/types.js';
import type { PageScanner } from '../search/pageScanner.js';
import type { TermsRepo } from '../storage/repositories/terms.js';
import { CompanionWorkService } from './companionWork.js';
import { CompanionArtifactStore } from '../companion/artifacts/store.js';
import { deliverCompanionLink } from './companionLinkTransport.js';
import { currentModelAttempts } from '../providers/llm/requestContext.js';
import { actorKey } from '../utils/handles.js';

type WorkAccess = Pick<Services, 'storage' | 'terms' | 'conversation' | 'permissions' | 'access'>;
type WorkServices = WorkAccess &
  Pick<
    Services,
    | 'agentRuntime'
    | 'config'
    | 'llm'
    | 'documents'
    | 'linkMedia'
    | 'bypassesGroupPlan'
    | 'usage'
    | 'quota'
  >;
type Transport = () => Api | undefined;

/** The session may have changed after enqueue or delivery. Recheck before writing either history. */
export async function mayPersistTaskResult(
  terms: Pick<TermsRepo, 'hasAccepted' | 'withoutHistory'>,
  actorId: number,
  context: Pick<ChatContext, 'chatId' | 'threadId' | 'withoutHistory'>,
) {
  return (
    !context.withoutHistory &&
    (await terms.hasAccepted(actorId)) &&
    !(await terms.withoutHistory(actorId, context.chatId, context.threadId ?? null))
  );
}

export function createWorkflows(
  services: WorkAccess,
  pageScanner: PageScanner,
  transport: Transport,
) {
  const { storage } = services;
  return storage.createReminderService({
    observe: async (workflow, signal) => {
      const urls = workflow.sourceUrls ?? [];
      if (!urls.length) throw new Error('No public sources configured');
      const pages = await pageScanner.scan(urls, signal);
      if (pages.length !== urls.length)
        throw new Error('Not all monitored sources could be read; baseline unchanged');
      return {
        sources: pages.map((page) => ({
          url: page.requestedUrl ?? page.url,
          title: page.title,
          text: page.text,
        })),
      };
    },
    authorize: async (scope) => {
      const user = await storage.users.getByTelegramId(scope.actorTelegramId);
      if (
        !user ||
        !(await services.terms.hasAccepted(user.handle, user.telegramId)) ||
        !(await services.conversation.isStarted(scope.chatId))
      )
        return false;
      const person = { telegramId: scope.actorTelegramId, userHandle: user.handle };
      const context = {
        chatId: scope.chatId,
        isGroup: scope.chatId < 0,
        isBotMentioned: true,
        isGroupAdmin: false,
        isReplyToBot: false,
      };
      return (
        services.access.isApproved(
          person,
          context,
          services.permissions.isBotAdminPerson(person),
        ) && (await services.permissions.checkAll(['allowed_user', 'not_banned'], person, context))
      );
    },
    send: async (reminder, signal) => {
      const api = transport();
      if (!api) throw new Error('Telegram transport unavailable');
      const sent = await api.sendMessage(
        reminder.scope.chatId,
        reminder.text,
        {
          ...(reminder.scope.threadId !== undefined
            ? { message_thread_id: reminder.scope.threadId }
            : {}),
        },
        signal as Parameters<Api['sendMessage']>[3],
      );
      return { messageId: sent.message_id };
    },
  });
}

export function createCompanionWork(services: WorkServices, transport: Transport) {
  const { storage, config, llm } = services;
  const { env } = config;
  return new CompanionWorkService({
    repository: storage.companionTasks,
    runtime: services.agentRuntime,
    artifacts: new CompanionArtifactStore(env.COMPANION_ARTIFACTS_PATH),
    enabled: env.COMPANION_TASKS_ENABLED,
    concurrency: env.COMPANION_TASK_CONCURRENCY,
    extractDocuments: async (files, ocrRequested) =>
      services.documents.formatForPrompt(
        await services.documents.extractAll(files, undefined, ocrRequested),
      ),
    deliverLink: async (input, url, task, authorize) => {
      const api = transport();
      if (!api) throw new Error('Telegram transport unavailable');
      return deliverCompanionLink(api, services.linkMedia, input, url, task, authorize);
    },
    authorize: async (input) => {
      const current = await storage.users.getByTelegramId(input.person.telegramId);
      const person = { ...input.person, userHandle: current?.handle ?? input.person.userHandle };
      return Boolean(
        (!input.quotaBypass || services.bypassesGroupPlan(person, input.context)) &&
        (await services.terms.hasAccepted(person.userHandle, person.telegramId)) &&
        (await services.permissions.checkAll(
          ['allowed_user', 'not_banned'],
          person,
          input.context,
        )) &&
        (await services.conversation.isStarted(input.context.chatId)) &&
        services.access.isApproved(
          person,
          input.context,
          services.permissions.isBotAdminPerson(person),
        ),
      );
    },
    recordUsage: async (input, usage, media) => {
      const modelAttempts = currentModelAttempts();
      await services.usage.record({
        ...(modelAttempts.length ? { modelAttempts } : {}),
        handle: actorKey(input.person.telegramId),
        chatId: input.context.chatId,
        provider: llm.name,
        model: input.model ?? config.brain.replyModel ?? null,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimatedTokens: usage.estimated ? usage.inputTokens + usage.outputTokens : 0,
        imageCalls: media?.imageCalls ?? 0,
        visionCalls: media?.visionCalls ?? 0,
        transcriptionCalls: 0,
        points: usage.inputTokens + usage.outputTokens + (media?.imageCalls ?? 0) * 100,
        costEstimate: 0,
      });
      if (!input.quotaBypass)
        await services.quota.recordLlmTokens(
          input.context.chatId,
          usage.inputTokens + usage.outputTokens,
        );
    },
    remember: async (input, text, messageIds, work) => {
      if (!(await mayPersistTaskResult(storage.terms, input.person.telegramId, input.context)))
        return;
      await services.conversation.addBotMessage(
        input.context.chatId,
        {
          messageText: text,
          timestamp: new Date(),
          imageDescription: null,
          voiceDescription: null,
        },
        {
          telegramTopicId: input.context.threadId ?? null,
          ...(messageIds[0] ? { messageId: messageIds[0] } : {}),
          ...(input.context.messageId ? { repliedToMessageId: input.context.messageId } : {}),
        },
      );
      if (work && text.trim())
        await storage.companionMemory.execute(
          {
            ownerTelegramId: input.person.telegramId,
            chatId: input.context.chatId,
            telegramTopicId: input.context.threadId ?? null,
          },
          {
            operation: 'remember',
            kind: 'operational',
            text: `${input.request.slice(0, 500)}\nEsito operativo (non biografia): ${text.slice(0, 1800)}`,
          },
          {
            source: 'task',
            taskId: work.taskId,
            artifactIds: work.artifactIds,
            requestKey: `task:${work.taskId}`,
            sourceAt: input.requestTime ? new Date(input.requestTime) : new Date(),
          },
        );
    },
  });
}
