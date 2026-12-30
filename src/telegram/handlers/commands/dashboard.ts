import { inRollout } from '../../../config/rollout.js';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { inQuietHours } from '../../../news/preferences.js';
import { Priority, type CommandSpec } from '../types.js';

export const dashboardCommand: CommandSpec = {
  command: 'pannello',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.FIRST,
  async handle({ services, context, person }) {
    const chatId = context.chatId;
    const [chat, report, mode] = await Promise.all([
      services.storage.chats.get(chatId),
      services.quota.getReport(chatId),
      services.modes.getActive(chatId),
    ]);
    if (!chat) return { rawText: 'Avvia la chat con /start' };
    const admin = context.isGroupAdmin || services.permissions.isBotAdminPerson(person);
    const stt = services.config.voice.stt;
    const [ffmpeg, whisper, weights] = await Promise.all(
      [
        access(stt.ffmpegBin, constants.X_OK),
        access(stt.whisperBin, constants.X_OK),
        access(stt.whisperModel, constants.R_OK),
      ].map((p) =>
        p.then(
          () => true,
          () => false,
        ),
      ),
    );
    const voiceIssues = [
      !ffmpeg ? 'FFmpeg' : null,
      !whisper ? 'Whisper' : null,
      !weights ? 'modello vocale' : null,
    ].filter(Boolean);
    const on = (v: boolean | undefined) => (v ? 'attivo' : 'spento');
    const voice = !inRollout(services.config.env, chatId, 'speech')
      ? 'fuori dal pilota'
      : voiceIssues.length
        ? 'manca ' + voiceIssues.join(', ')
        : services.stt.enabled
          ? 'locale pronto'
          : 'disabilitato dal gestore';
    const posting = (enabled: boolean | undefined, available: boolean) =>
      !enabled
        ? 'spento'
        : !available
          ? 'servizio disabilitato'
          : !chat.isStarted
            ? 'chat ferma'
            : services.isFreePlan(report.plan)
              ? 'piano Free'
              : inQuietHours(chat.quietHours)
                ? 'fascia silenziosa'
                : 'attivo';
    const { daily, plan } = report;
    const lines = [
      'GOONEURO  ·  ' + (chat.isStarted ? 'In ascolto' : 'In pausa'),
      [chat.language, mode?.name, context.threadId ? 'Topic ' + context.threadId : null]
        .filter(Boolean)
        .join('  ·  '),
      '',
      'Voce e media',
      '/trascrivi  ·  ' + voice,
      '/voice  ·  ' + on(services.tts.enabled),
      '/linkmedia  ·  ' + on(services.linkMedia.enabled && chat.linkMedia !== false),
      '',
      'Conversazione',
      '/conversationtracker  ·  ' + on(chat.conversationTracker),
      '/autoengage  ·  ' + on(chat.autoengage),
      '/facts  ·  ricordi personali     /tos  ·  consenso',
      '/lavori  ·  stato delle richieste',
      '',
      'Pubblicazioni',
      '/autopost  ·  ' +
        posting(chat.autopost, services.config.auto.autopostEnabled && services.news.enabled),
      '/imageautopost  ·  ' +
        posting(
          chat.imageAutopost,
          services.config.auto.generatedImageAutopostEnabled &&
            services.generatedImagePoster.enabled,
        ),
      chat.quietHours
        ? 'Pausa ' + chat.quietHours.start + ' – ' + chat.quietHours.end + ' (Roma)'
        : '',
      '',
      'Piano ' + plan.id.toUpperCase() + '  ·  /quota',
      daily.conversations +
        '/' +
        plan.conversationDaily +
        ' turni  ·  ' +
        daily.llmTokens +
        '/' +
        plan.llmTokensDaily +
        ' token',
      daily.media +
        '/' +
        plan.mediaDaily +
        ' media  ·  ' +
        Math.ceil(daily.mediaBytes / 1048576) +
        ' MiB',
    ];
    if (admin) {
      const stats = await services.storage.usage.chatTotals(chatId);
      lines.push(
        '',
        'Ultime 24 ore  ·  consumi registrati',
        stats.attempts + ' tentativi modello  ·  ' + stats.failures + ' non riusciti',
        stats.audioSeconds + ' s di audio  ·  ' + stats.imageCalls + ' generazioni immagine',
        '',
        'Impostazioni amministratore',
        '/language  ·  /mode list  ·  /models',
        '/autopost orari 23:00 08:00  ·  /autopost stato',
        'I comandi degli interruttori cambiano lo stato del gruppo.',
      );
    }
    return { rawText: lines.filter((line) => line !== undefined).join('\n'), textFormat: 'plain' };
  },
};
