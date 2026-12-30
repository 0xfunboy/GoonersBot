import { createHash } from 'node:crypto';
import type { Reminder } from '../../../companion/workflows/reminders.js';
import { Priority, type CommandSpec } from '../types.js';

function fold(line: string) {
  let segment = '';
  const parts: string[] = [];
  for (const char of line) {
    if (Buffer.byteLength(segment + char) > 75) {
      parts.push(segment);
      segment = ' ';
    }
    segment += char;
  }
  return [...parts, segment].join('\r\n');
}

function stamp(date: Date) {
  return date.toISOString().replace(/[-:]|\.\d{3}/gu, '');
}

/** Export just the next scheduled occurrence. No recipients, links or external calendar calls. */
export function calendarFile(
  item: Pick<Reminder, 'id' | 'createdAt' | 'text' | 'nextRunAt' | 'version'>,
) {
  const summary = item.text
    .replace(/\\/g, '\\\\')
    .replace(/[\r\n]+/g, '\\n')
    .replace(/[;,]/g, '\\$&');
  const uid = createHash('sha256')
    .update(item.id + item.nextRunAt.toISOString())
    .digest('hex');
  return Buffer.from(
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Gooneuro//Agenda//IT',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      'UID:' + uid + '@gooneuro.local',
      'DTSTAMP:' + stamp(item.createdAt),
      'DTSTART:' + stamp(item.nextRunAt),
      'SEQUENCE:' + item.version,
      'CLASS:PRIVATE',
      'SUMMARY:' + summary,
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ]
      .map(fold)
      .join('\r\n'),
  );
}

export const agendaCommand: CommandSpec = {
  command: 'agenda',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  async handle({ person, context, services, args }) {
    if (context.isGroup || context.chatId !== person.telegramId)
      return { rawText: 'Apri la chat privata per consultare i tuoi promemoria personali.' };
    const service = services.workflows;
    if (!service) return { rawText: 'I promemoria sono disattivati.' };
    const scope = {
      actorTelegramId: person.telegramId,
      chatId: context.chatId,
      ...(context.threadId !== undefined ? { threadId: context.threadId } : {}),
    };
    const items = (await service.list(scope)).filter(
      (item) => !item.kind || item.kind === 'reminder',
    );
    const [action, id, version] = args;
    const when = (item: Reminder) =>
      item.nextRunAt.toLocaleString('it-IT', { timeZone: item.timezone }) + ' ' + item.timezone;
    if (!action)
      return {
        textFormat: 'plain',
        rawText: items.length
          ? [
              'Promemoria personali',
              '/agenda vedi ID per l’anteprima',
              '',
              ...items.map(
                (row) =>
                  row.id +
                  ' · ' +
                  row.status +
                  '\n' +
                  when(row) +
                  ' · ' +
                  row.text.replace(/\s+/gu, ' ').slice(0, 100),
              ),
            ].join('\n')
          : 'Nessun promemoria personale attivo.',
      };
    const item = items.find((row) => row.id === id);
    if (!item) return { rawText: 'Promemoria non trovato. Aggiorna con /agenda.' };
    if (action === 'vedi' || action === 'preview')
      return {
        textFormat: 'plain',
        rawText: [
          when(item),
          item.text,
          '',
          item.status === 'active' ? '/agenda ics ' + item.id + ' ' + item.version : '',
          '/agenda annulla ' + item.id + ' ' + item.version,
          'Il file contiene solo la prossima occorrenza. La revoca nel bot non elimina copie già esportate.',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    if (version !== String(item.version))
      return {
        rawText: 'Controlla la versione aggiornata con /agenda vedi ' + item.id,
        textFormat: 'plain',
      };
    if (action === 'ics' && item.status === 'active')
      return { documentBuffer: calendarFile(item), documentFilename: 'promemoria.ics' };
    if (action === 'annulla' || action === 'cancel') {
      const cancelled = await service.cancel({ id: item.id, scope, expectedVersion: item.version });
      return {
        rawText: cancelled ? 'Promemoria annullato.' : 'Promemoria cambiato. Aggiorna con /agenda.',
      };
    }
    return { rawText: 'Azione non disponibile. Aggiorna con /agenda.' };
  },
};
