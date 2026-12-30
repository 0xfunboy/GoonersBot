import type { ToolExecutionContext, ToolExecutionOutput } from '../../agent/index.js';
import type { RuntimeData } from './contracts.js';

export function textOutput(text: string, summary: string): ToolExecutionOutput {
  const clean = text.trim();
  return {
    summary: summary.trim().slice(0, 6_000),
    data: { kind: 'text', text: clean } satisfies RuntimeData,
    verified: Boolean(clean),
  };
}

export function failedOutput(summary: string): ToolExecutionOutput {
  return { summary, verified: false };
}

export function toolQuery(ctx: ToolExecutionContext, fallback: string): string {
  return (ctx.action.query || stringArg(ctx, 'query') || fallback).trim().slice(0, 2_000);
}

export function stringArg(ctx: ToolExecutionContext, key: string): string | undefined {
  const value = ctx.action.args[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function dependencyOutputs(ctx: ToolExecutionContext): ToolExecutionOutput[] {
  return [...ctx.dependencies.values()];
}

export function asRuntimeData(value: unknown): RuntimeData | null {
  if (!value || typeof value !== 'object' || !('kind' in value)) return null;
  return value as RuntimeData;
}

export function firstUrl(value: string | undefined): string | undefined {
  return value?.match(/https?:\/\/[^\s<>"']+/i)?.[0];
}
