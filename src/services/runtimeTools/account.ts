import { memoryOperation, connectedOperation } from '../companionOperations.js';
import type { AgentToolRegistry } from '../../agent/index.js';
import type { AgentRuntimeInput, AgentRuntimeDependencies } from './contracts.js';
import { textOutput, failedOutput, stringArg } from './shared.js';

export function accountTools(
  deps: Pick<AgentRuntimeDependencies, 'companionMemory' | 'email' | 'integrations' | 'systemInfo'>,
  input: AgentRuntimeInput,
) {
  return {
    companion_memory: (ctx) => memoryOperation(deps.companionMemory, input, ctx),
    connected_service: (ctx) => connectedOperation(deps.integrations?.(), input, ctx),
    email: async (toolCtx) => {
      const emailSvc = deps.email;
      if (!emailSvc?.isOwner(input.person, input.context)) {
        return failedOutput('Email client is not configured or enabled.');
      }
      const op = stringArg(toolCtx, 'operation') || stringArg(toolCtx, 'intent') || 'list';
      if (op === 'send') {
        if (!emailSvc.canSend) {
          return failedOutput('Invio email SMTP non configurato.');
        }
        const to = stringArg(toolCtx, 'to') ?? '';
        const subject = stringArg(toolCtx, 'subject') ?? '';
        const body = stringArg(toolCtx, 'body') ?? stringArg(toolCtx, 'text') ?? '';
        const inReplyTo = stringArg(toolCtx, 'inReplyTo') || undefined;
        if (!to || !body) {
          return failedOutput(
            'Per inviare una email servono destinatario (args.to) e testo (args.body).',
          );
        }
        const draft = await emailSvc.prepareDraft(input.person, input.context, {
          to,
          subject: subject || '(senza oggetto)',
          text: body,
          inReplyTo,
        });
        const msg = [
          'Bozza privata da verificare. Nessuna email inviata.',
          `A ${draft.to.join(', ')}`,
          draft.subject,
          '',
          draft.text,
          '',
          'La bozza scade tra 10 minuti.',
          '/posta conferma ' + draft.token,
          '/posta annulla ' + draft.token,
        ].join('\n');
        return textOutput(msg, 'Bozza preparata. Nessuna email inviata.');
      }
      if (op === 'read') {
        const id = stringArg(toolCtx, 'id') ?? toolCtx.action.query?.trim() ?? '';
        if (!id) return failedOutput('Indica l’ID dell’email da leggere.');
        const msg = await emailSvc.read(input.person, input.context, id);
        if (!msg) return failedOutput('Email non trovata.');
        const bodyText = [
          `[${msg.direction}] ${msg.subject}`,
          `Da: ${msg.from}`,
          `A: ${msg.to.join(', ') || '(nessuno)'}`,
          `Data: ${msg.receivedAt.toISOString()}`,
          `ID: ${msg._id}`,
          '',
          msg.textBody.slice(0, 6_000),
        ].join('\n');
        return textOutput(bodyText, `Email "${msg.subject}" (${msg.direction}) da ${msg.from}`);
      }
      if (op === 'search') {
        const query = stringArg(toolCtx, 'query') ?? toolCtx.action.query?.trim() ?? input.request;
        const matches = await emailSvc.search(input.person, input.context, query, 8);
        if (matches.length === 0) {
          const msg = `Nessuna email trovata per "${query}".`;
          return textOutput(msg, msg);
        }
        const bodyText = matches
          .map(
            (m) =>
              `- [${m.direction}] ${m.receivedAt.toISOString()} | Da: ${m.from} | Oggetto: ${m.subject} | ID: ${m._id}\n  ${m.snippet}`,
          )
          .join('\n');
        return textOutput(bodyText, `${matches.length} email trovate per "${query}".`);
      }
      if (op !== 'list') return failedOutput('Operazione di posta non valida.');
      const recent = await emailSvc.listRecent(input.person, input.context, 10);
      if (recent.length === 0) {
        const msg = `${emailSvc.statusSummary()}\nNessuna email in archivio.`;
        return textOutput(msg, msg);
      }
      const bodyText =
        `${emailSvc.statusSummary()}\n` +
        recent
          .map(
            (m) =>
              `- [${m.direction}] ${m.receivedAt.toISOString()} | Da: ${m.from} | A: ${m.to.join(', ')} | Oggetto: ${m.subject} | ID: ${m._id}\n  ${m.snippet}`,
          )
          .join('\n');
      return textOutput(bodyText, `${recent.length} email recenti nella casella.`);
    },
    model_catalog: async (toolCtx) => {
      const sysInfo = deps.systemInfo;
      if (!sysInfo?.hasModelCatalog) {
        return failedOutput('GemRouter model catalog is not configured.');
      }
      const result = await sysInfo.fetchModelCatalogContext({
        capability: stringArg(toolCtx, 'capability'),
        filter: stringArg(toolCtx, 'filter'),
      });
      if (!result) {
        return failedOutput('Catalogo live GemRouter non disponibile al momento.');
      }
      return textOutput(result.block, result.summary);
    },
  } satisfies AgentToolRegistry;
}
