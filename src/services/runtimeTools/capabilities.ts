import {
  isNewCapabilityInstallation,
  isVerifiedCapabilityExecution,
  isVerifiedCapabilityReuse,
} from '../../capabilities/types.js';
import type { AgentToolRegistry } from '../../agent/index.js';
import type { RuntimeData, AgentRuntimeInput, AgentRuntimeDependencies } from './contracts.js';
import { textOutput, failedOutput, toolQuery, stringArg } from './shared.js';

export function capabilityTools(
  deps: Pick<AgentRuntimeDependencies, 'capabilities'>,
  input: AgentRuntimeInput,
) {
  return {
    capability_forge: async (toolCtx) => {
      const request = toolQuery(toolCtx, input.request);
      const requestedCommand = stringArg(toolCtx, 'command');
      const recipeId = stringArg(toolCtx, 'recipeId');
      const lifecycle = stringArg(toolCtx, 'intent');
      if (lifecycle && ['disable', 'enable', 'retire'].includes(lifecycle)) {
        if (!recipeId) return failedOutput('Indica la capacità installata da modificare.');
        const changed = await deps.capabilities.setLifecycle(
          recipeId,
          lifecycle === 'enable' ? 'active' : lifecycle === 'retire' ? 'retired' : 'disabled',
          Boolean(input.allowCapabilityInstall),
        );
        return textOutput(
          `Capacità ${changed.description}: ${changed.lifecycle}, revisione ${changed.revision}.`,
          `Capacità ${changed.id} aggiornata senza cambiare permessi o obiettivi.`,
        );
      }
      const recipe = recipeId
        ? await deps.capabilities.executeRecipe({
            recipeId,
            revision: Number(toolCtx.action.args['revision']) || undefined,
            input: request,
            language: input.language,
            chatId: input.quotaBypass ? undefined : input.context.chatId,
            model: input.model,
            signal: toolCtx.signal,
          })
        : null;
      if (recipeId && !recipe)
        return failedOutput(
          'La versione della capacità non è attiva o non è disponibile; non ho installato un sostituto.',
        );
      const existing =
        recipe ??
        (requestedCommand && deps.capabilities.hasCommand(requestedCommand)
          ? await deps.capabilities.executeCommand({
              command: requestedCommand,
              input: request,
              language: input.language,
              ...(input.quotaBypass ? {} : { chatId: input.context.chatId }),
              ...(input.model ? { model: input.model } : {}),
              signal: toolCtx.signal,
            })
          : null);
      if (requestedCommand && !existing)
        return failedOutput(
          'La capacità indicata non è attiva; nessuna nuova installazione implicita.',
        );
      const result =
        existing ??
        (await deps.capabilities.acquire({
          request,
          language: input.language,
          allowInstall: Boolean(input.allowCapabilityInstall),
          ...(input.quotaBypass ? {} : { chatId: input.context.chatId }),
          ...(input.model ? { model: input.model } : {}),
          signal: toolCtx.signal,
        }));
      const installed = isNewCapabilityInstallation(result);
      const reused = isVerifiedCapabilityReuse(result);
      const verified = isVerifiedCapabilityExecution(result);
      const commandLine = installed
        ? `\nInstalled and verified command: /${result.command}`
        : reused
          ? `\nExisting command executed successfully: /${result.command}`
          : '';
      return {
        summary: `${result.text}${commandLine}`.trim(),
        data: {
          kind: 'capability',
          text: result.text,
          ...(result.capabilityId ? { capabilityId: result.capabilityId } : {}),
          ...(result.command ? { command: result.command } : {}),
          status: result.status,
          installed,
        } satisfies RuntimeData,
        evidence: result.sources.map((source) => ({ source })),
        verified,
      };
    },
  } satisfies AgentToolRegistry;
}
