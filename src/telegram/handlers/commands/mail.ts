import type { CommandSpec } from '../types.js';
import { Priority } from '../types.js';

export const mailCommand: CommandSpec = {
  command: 'posta',
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  async handle({ person, context, services, args, message }) {
    const mail = services.email;
    if (!mail?.isOwner(person, context))
      return { rawText: 'Posta disponibile solo nella chat privata del titolare.' };
    const [action, token] = args;
    const plain = (body: string) => ({
      textFormat: 'plain' as const,
      rawText: body.length > 3900 ? body.slice(0, 3870) + '\n[… testo troncato]' : body,
    });
    if (action === 'elenco' || (action === 'cerca' && token)) {
      const rows =
        action === 'cerca'
          ? await mail.search(person, context, args.slice(1).join(' '))
          : await mail.listRecent(person, context);
      return plain(
        rows.map((row) => [row._id, row.from, row.subject].join(' · ')).join('\n') ||
          'Nessun messaggio trovato.',
      );
    }
    if (action === 'leggi' && token) {
      const row = await mail.read(person, context, token);
      return plain(
        row ? [row.from, row.subject, '', row.textBody].join('\n') : 'Messaggio non trovato.',
      );
    }
    if (action === 'bozza') {
      const parts = message.messageText.replace(/^\/\S+\s+bozza\s*/i, '').split('|');
      const [to, subject, ...body] = parts;
      if (!to?.trim() || !subject?.trim() || !body.join('|').trim())
        return plain('/posta bozza indirizzo | oggetto | testo');
      try {
        const draft = await mail.prepareDraft(person, context, {
          to: to.trim(),
          subject: subject.trim(),
          text: body.join('|').trim(),
        });
        return plain(
          [
            'Bozza privata · valida 10 minuti',
            draft.to.join(', '),
            draft.subject,
            '',
            draft.text,
            '',
            '/posta conferma ' + draft.token,
            '/posta annulla ' + draft.token,
          ].join('\n'),
        );
      } catch {
        return plain('Bozza non confermata. Verifica SMTP, destinatari e lunghezza del testo.');
      }
    }
    if (!['conferma', 'annulla'].includes(action ?? '') || !token || args.length !== 2)
      return plain(
        '/posta elenco\n/posta cerca termini\n/posta leggi ID\n/posta bozza indirizzo | oggetto | testo\n/posta conferma ID oppure /posta annulla ID · entro 10 minuti',
      );
    const result = await mail.confirmDraft(person, context, token, action === 'annulla');
    if (result === 'expired') return { rawText: 'Bozza inesistente, scaduta o già utilizzata.' };
    if (result === 'cancelled') return { rawText: 'Bozza eliminata.' };
    if (result === 'unknown')
      return {
        rawText:
          'Esito non confermato. Controlla la casella prima di procedere. Non ripeterò l’invio.',
      };
    return {
      rawText: `Email inviata a ${result.sentTo.join(', ')}. ${result.audited ? 'Copia di audit consegnata.' : 'Copia di audit da verificare.'}`,
      textFormat: 'plain',
    };
  },
};
