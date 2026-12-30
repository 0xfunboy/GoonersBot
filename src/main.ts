import { inQuietHours } from './news/preferences.js';
import { publishOnce } from './services/autonomousPoster.js';
import { InputFile } from 'grammy';
import { loadConfig } from './config/index.js';
import { createLLMProvider, createMiningLLMProvider } from './providers/llm/index.js';
import { Storage } from './storage/index.js';
import { Services } from './services/index.js';
import { createBot } from './telegram/bot.js';
import { Scheduler } from './jobs/scheduler.js';
import { runAnimeReleaseJob } from './jobs/animeReleaseJob.js';
import { createAnimeReleaseNotifier } from './jobs/animeReleaseNotifier.js';
import { runLearnNotifyJob } from './jobs/learnNotifyJob.js';
import { runLegacyMaintenance } from './jobs/legacyMaintenance.js';
import { runMemoryMiningJob } from './jobs/memoryMiningJob.js';
import { KNOWLEDGE_SEED } from './knowledge/seed.js';
import { getLogger } from './utils/logger.js';
import { currentLlmUsage, runWithGroupPlan } from './providers/llm/requestContext.js';
import { renderTelegramText } from './telegram/format.js';

/**
 * One versioned historical pass seeds both projections with the same dedicated Gemma route.
 * Per-window checkpoints make restarts cheap and keep an invalid structured response retryable.
 */
async function runInitialCommunityBackfill(
  config: ReturnType<typeof loadConfig>,
  storage: Storage,
  services: Services,
): Promise<void> {
  await runMemoryMiningJob(
    storage,
    services.lore,
    config,
    services.socialLearning,
    services.access.list().chats,
    { backfill: true },
  );
}

async function main(): Promise<void> {
  const log = getLogger();
  log.info('GoonersBot starting up');

  // 1. Config (fails fast on invalid/missing required env).
  const config = loadConfig();

  // 2. Storage.
  const storage = await Storage.connect(config.env);
  await storage.ensureIndexes();
  if (config.env.KNOWLEDGE_SEED_ON_BOOT) {
    await storage.knowledge.upsertMany(KNOWLEDGE_SEED);
    log.info({ entries: KNOWLEDGE_SEED.length }, 'knowledge base seeded');
  }

  // 3. LLM provider (env-selected; capabilities logged).
  const llm = createLLMProvider(config.llm, config.embeddings);
  const miningLlm = createMiningLLMProvider(config.miningLlm);

  // 4. Services.
  const services = new Services(config, storage, llm, miningLlm);
  await services.permissions.initialize();
  await services.terms.recoverPending();
  await services.capabilities.initialize();
  await services.localDevelopment.initialize();
  // 5. Telegram bot.
  const goonerBot = await createBot(config, services);

  // 6. Background scheduler (incl. probabilistic autonomous posting into opted-in chats).
  const autopostTick = async (): Promise<void> => {
    const chats = await storage.chats.listForAutopost(services.access.list().chats);
    for (const c of chats) {
      if (inQuietHours(c.quietHours)) continue;
      const plan = await services.planForChat(c.chatId);
      if (services.isFreePlan(plan) || Math.random() >= config.auto.autopostProbability) continue;
      await runWithGroupPlan(
        plan.id,
        async () => {
          try {
            const post = await services.autonomousPoster.compose(c.language, 'news', {
              chatId: c.chatId,
            });
            if (!post?.text || post.imageBuffer) return;
            const rendered = renderTelegramText(post.text, 'markdown');
            await publishOnce(post.delivery, () =>
              goonerBot.bot.api.sendMessage(c.chatId, rendered.text, {
                parse_mode: rendered.parseMode,
              }),
            );
          } catch (err) {
            log.warn({ err, chatId: c.chatId }, 'autopost failed');
          } finally {
            const usage = currentLlmUsage();
            await services.quota
              .recordLlmTokens(c.chatId, (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0))
              .catch((err) => log.warn({ err, chatId: c.chatId }, 'news token accounting failed'));
          }
        },
        { chatId: c.chatId },
      );
    }
  };
  const generatedImageTick = async (): Promise<void> => {
    const chats = await storage.chats.listForImageAutopost(services.access.list().chats);
    for (const c of chats) {
      if (inQuietHours(c.quietHours)) continue;
      const plan = await services.planForChat(c.chatId);
      if (services.isFreePlan(plan)) continue;
      if (Math.random() >= config.auto.generatedImageAutopostProbability) continue;
      const execution = await runWithGroupPlan(
        plan.id,
        async () => {
          const post = await services.generatedImagePoster.compose(c.chatId, c.language);
          return { post, usage: currentLlmUsage() };
        },
        { chatId: c.chatId },
      );
      const post = execution.post;
      const llmTokens = (execution.usage?.inputTokens ?? 0) + (execution.usage?.outputTokens ?? 0);
      await services.quota
        .recordLlmTokens(c.chatId, llmTokens)
        .catch((err) =>
          log.warn({ err, chatId: c.chatId }, 'generated image autopost token accounting failed'),
        );
      if (!post) continue;
      try {
        const rendered = renderTelegramText(post.text, 'markdown');
        await goonerBot.bot.api.sendPhoto(c.chatId, new InputFile(post.imageBuffer), {
          caption: rendered.text,
          parse_mode: rendered.parseMode,
          ...(post.imageSpoiler ? { has_spoiler: true } : {}),
        });
        log.info(
          {
            chatId: c.chatId,
            llmCalls: execution.usage?.calls ?? 0,
            llmTokens,
            imageCalls: post.generationAttempts,
            visionCalls: post.visionCalls,
          },
          'generated image autopost delivered',
        );
      } catch (err) {
        log.warn({ err, chatId: c.chatId }, 'generated image autopost send failed');
      }
    }
  };
  /**
   * Announce newly aired episodes to the chats that follow them.
   *
   * The job claims each notification before this callback runs, so returning false (delivery
   * failed) is what releases the claim and lets the next tick retry - never a duplicate send.
   */
  const animeReleaseNotifier = createAnimeReleaseNotifier({
    api: goonerBot.bot.api,
    users: storage.users,
    animeArchive: services.animeArchive,
    log,
  });
  const animeReleaseTick = async (): Promise<void> => {
    await runAnimeReleaseJob(
      config.anime,
      storage,
      services.animeCatalog,
      async (series) => {
        if (!services.animeArchive.enabled) return null;
        const signal = AbortSignal.timeout(12_000);
        const titles = [
          ...new Set(
            [
              series.title,
              series.titleEnglish,
              series.titleRomaji,
              series.titleNative,
              ...series.aliases,
            ].filter((title): title is string => Boolean(title?.trim())),
          ),
        ].slice(0, 3);
        for (const title of titles) {
          const availability = await services.animeArchive.findLatestAvailability(title, {
            signal,
            bypassCache: true,
          });
          if (availability.match) {
            return {
              series: availability.match.series,
              episode: availability.match.episode,
            };
          }
          if (signal.aborted) break;
        }
        return null;
      },
      animeReleaseNotifier,
    );
  };
  /** Tell the admin a /learn job finished, with the one command they need next. */
  const learnNotifyTick = async (): Promise<void> => {
    await runLearnNotifyJob(
      services.localDevelopment,
      storage,
      async ({ chatId, job, nextCommand }) => {
        const headline =
          job.state === 'ready'
            ? `\u2705 Job \`${job.id.slice(0, 8)}\` pronto: diff verificata, nulla \u00e8 stato applicato.`
            : job.state === 'applied'
              ? `\u2705 Job \`${job.id.slice(0, 8)}\` applicato al repository.`
              : job.state === 'cancelled'
                ? `Job \`${job.id.slice(0, 8)}\` annullato.`
                : `\u26a0\ufe0f Job \`${job.id.slice(0, 8)}\` terminato: \`${job.state}\`${job.resultCode ? ` (${job.resultCode})` : ''}.`;
        const rendered = renderTelegramText(
          [headline, nextCommand ? `Prossimo passo: \`${nextCommand}\`` : '']
            .filter(Boolean)
            .join('\n'),
          'markdown',
        );
        try {
          await goonerBot.bot.api.sendMessage(chatId, rendered.text, {
            parse_mode: rendered.parseMode,
          });
          return true;
        } catch (err) {
          log.warn({ err, chatId, jobId: job.id }, 'learn notification send failed');
          return false;
        }
      },
    );
  };
  const scheduler = new Scheduler(
    config,
    storage,
    services.lore,
    autopostTick,
    generatedImageTick,
    services.socialLearning,
    () => services.access.list().chats,
    animeReleaseTick,
    learnNotifyTick,
    async () => services.kickAnimeArchiveWorker(),
    async () => {
      await services.email.pollInbox();
    },
  );
  scheduler.start();

  // 7. Start polling.
  await goonerBot.start();
  log.info('GoonersBot is live');
  const maintenanceStop = new AbortController();
  let maintenance: Promise<void> | undefined;
  let maintenanceDone = false;
  const startMaintenance = () => {
    if (
      !config.env.LEGACY_MAINTENANCE_ENABLED ||
      maintenance ||
      maintenanceDone ||
      maintenanceStop.signal.aborted
    )
      return;
    maintenance = runLegacyMaintenance(storage, services, maintenanceStop.signal)
      .then(() => {
        maintenanceDone = true;
      })
      .catch((err) =>
        log.warn({ err }, 'legacy maintenance interrupted, will retry after checkpoint'),
      )
      .finally(() => {
        maintenance = undefined;
      });
  };
  startMaintenance();
  // The first historical extraction can spend an LLM timeout budget. Polling must be live before
  // that
  // work starts, otherwise one exhausted provider can make a healthy bot look offline for minutes.
  let communityBackfillPromise: Promise<void> | undefined;
  const runCommunityBackfill = (): void => {
    startMaintenance();
    if (!config.env.MEMORY_MINING_ENABLED || communityBackfillPromise) return;
    communityBackfillPromise = runInitialCommunityBackfill(config, storage, services)
      .catch((err) =>
        log.warn({ err }, 'community backfill attempt failed; checkpoints will retry'),
      )
      .finally(() => {
        communityBackfillPromise = undefined;
      });
  };
  const communityBackfillTimer = setTimeout(runCommunityBackfill, 1_000);
  communityBackfillTimer.unref();
  const communityBackfillRetry = setInterval(runCommunityBackfill, 5 * 60_000);
  communityBackfillRetry.unref();

  // Graceful shutdown on signals (restart-friendly; no destructive teardown).
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down gracefully');
    maintenanceStop.abort();
    clearTimeout(communityBackfillTimer);
    clearInterval(communityBackfillRetry);
    // Leave room before the service manager's 30-second hard kill.
    const deadline = setTimeout(() => {
      log.error('shutdown deadline exceeded, pending leases will be reconciled on startup');
      process.exit(1);
    }, 27_000);
    let failed = false;
    async function close(name: string, action: () => Promise<unknown>) {
      try {
        await action();
      } catch (err) {
        failed = true;
        log.warn({ err, name }, 'shutdown step failed');
      }
    }
    await Promise.all([
      close('telegram', () => goonerBot.stop()),
      close('scheduler', () => scheduler.stop()),
    ]);
    await Promise.all([
      close('companion', () => services.companionWork.stop()),
      close('workflows', async () => services.workflows?.stop()),
      close('archive', () => services.shutdownAnimeArchive()),
      close('links', () => services.linkMedia.shutdown()),
      close('local development', () => services.localDevelopment.shutdown()),
      maintenance,
      communityBackfillPromise,
    ]);
    await close('storage', () => storage.close());
    clearTimeout(deadline);
    process.exit(failed ? 1 : 0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal startup error:', err);
  process.exit(1);
});
