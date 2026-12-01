import type { ErrorDiagnostic } from './types.js';

const trusted = new WeakSet<object>();
const identityFields = ['runtimeId', 'agentId', 'modelRequestId', 'inputId', 'inputRequestId', 'controlOperationId', 'controlRequestId', 'upstreamRequestId'] as const;
const choices = {
  layer: ['gateway', 'executor', 'runtime'],
  stage: ['upstream_request', 'upstream_response', 'upstream_stream', 'downstream_delivery', 'execution', 'interrupt', 'stop', 'input_wait'],
  category: ['upstream_rejected', 'missing_body', 'invalid_content_type', 'protocol_error', 'terminal_missing',
    'usage_unavailable', 'transport_failed', 'delivery_failed', 'model_failed', 'interrupted', 'stop_unconfirmed', 'input_wait_failed'],
  nextStep: ['check_host_credentials', 'check_host_permissions', 'inspect_request', 'inspect_stop_receipt'],
  control: ['requested', 'confirmed', 'unconfirmed'],
  dispatch: ['started', 'not_dispatched', 'unknown'],
  upstreamTerminal: ['completed', 'incomplete', 'failed'],
  protocolCheck: ['passed', 'failed', 'not_performed'],
  delivery: ['complete', 'failed', 'unknown'],
  interruption: ['deadline', 'downstream_disconnect', 'credential_revoked', 'gateway_closed', 'executor_aborted', 'unknown'],
} as const;

function allowed(field: keyof typeof choices, value: unknown) {
  return typeof value === 'string' && (choices[field] as readonly string[]).includes(value);
}

/** Decode the bounded Host wire contract. Arbitrary exception details are never copied. */
export function parseErrorDiagnostic(value: unknown): ErrorDiagnostic | undefined {
  if (!value || typeof value !== 'object') return;
  const input = value as Record<string, unknown>;
  if (input.schemaVersion !== 1 || !allowed('layer', input.layer) || !allowed('stage', input.stage) ||
      !allowed('category', input.category) || !allowed('nextStep', input.nextStep)) return;
  const result: Record<string, unknown> = { schemaVersion: 1, layer: input.layer, stage: input.stage,
    category: input.category, nextStep: input.nextStep };
  for (const key of identityFields) {
    if (typeof input[key] === 'string' && /^[A-Za-z0-9_.:-]{1,256}$/.test(input[key])) result[key] = input[key];
  }
  if (Number.isInteger(input.upstreamStatus) && Number(input.upstreamStatus) >= 100 && Number(input.upstreamStatus) <= 599) result.upstreamStatus = input.upstreamStatus;
  if (Number.isInteger(input.retryAfterSeconds) && Number(input.retryAfterSeconds) >= 0 && Number(input.retryAfterSeconds) <= 86400) result.retryAfterSeconds = input.retryAfterSeconds;
  if (['non_2xx', 'missing_body', 'invalid_content_type'].includes(input.rejectionKind as string)) result.rejectionKind = input.rejectionKind;
  const facts: Record<string, unknown> = {};
  if (input.facts && typeof input.facts === 'object') {
    const values = input.facts as Record<string, unknown>;
    for (const key of ['control', 'dispatch', 'upstreamTerminal', 'protocolCheck', 'delivery', 'interruption'] as const) {
      if (allowed(key, values[key])) facts[key] = values[key];
    }
  }
  result.facts = Object.freeze(facts);
  trusted.add(result);
  return Object.freeze(result) as unknown as ErrorDiagnostic;
}

/** Only framework producers and the Host RPC decoder establish this provenance. */
export function createErrorDiagnostic(value: ErrorDiagnostic): ErrorDiagnostic {
  const result = parseErrorDiagnostic(value);
  if (!result) throw new TypeError('Invalid framework error diagnostic');
  return result;
}

export function isErrorDiagnostic(value: unknown): value is ErrorDiagnostic {
  return !!value && typeof value === 'object' && trusted.has(value);
}

export function errorDiagnostic(error: unknown): ErrorDiagnostic | undefined {
  const value = error as { diagnostic?: unknown; event?: { error?: unknown } } | undefined;
  if (isErrorDiagnostic(value?.diagnostic)) return value.diagnostic;
  const nested = value?.event?.error as { diagnostic?: unknown } | undefined;
  if (isErrorDiagnostic(nested?.diagnostic)) return nested.diagnostic;
}

export function diagnosticMessage(diagnostic: ErrorDiagnostic): string {
  if (diagnostic.stage === 'input_wait') return 'Input wait ended without confirmed completion. Inspect the original input receipt and execution evidence.';
  if (diagnostic.upstreamStatus === 401) return 'Model upstream rejected Host credentials. Check the Host model credentials.';
  if (diagnostic.upstreamStatus === 403) return 'Model upstream denied access. Check the Host model permissions.';
  if (diagnostic.category === 'interrupted') return 'Execution was interrupted. Inspect the original request and stop receipts.';
  return 'Framework execution failed. Inspect the original request evidence.';
}

/** Preserve only recognized facts from a failure with framework provenance. */
export function frameworkErrorFields(error: unknown) {
  const diagnostic = errorDiagnostic(error);
  if (!diagnostic) return {};
  const input = error as { receipt?: { inputId?: unknown; status?: unknown; disposition?: unknown } };
  const receipt = input?.receipt;
  const inputId = diagnostic.inputId;
  const accepted = receipt?.status === 'accepted' && ['started', 'queued', 'handled'].includes(receipt.disposition as string);
  return {
    diagnostic, message: diagnosticMessage(diagnostic),
    ...(diagnostic.runtimeId ? { runtimeId: diagnostic.runtimeId } : {}),
    ...(diagnostic.agentId ? { agentId: diagnostic.agentId } : {}),
    ...(diagnostic.inputRequestId ? { requestId: diagnostic.inputRequestId } : {}),
    ...(inputId ? { inputId } : {}),
    ...(inputId && receipt?.inputId === inputId && (accepted || receipt.status === 'unknown') ? {
      receipt: { inputId, status: receipt.status as 'accepted' | 'unknown',
        ...(accepted ? { disposition: receipt.disposition as 'started' | 'queued' | 'handled' } : {}) },
    } : {}),
  };
}

/** Runtime snapshots and subscriber copies keep immutable diagnostic provenance. */
export function cloneWithDiagnostics<T>(value: T): T {
  const copy = structuredClone(value);
  const pending: { source: unknown; target: unknown }[] = [{ source: value, target: copy }];
  const visited = new WeakSet<object>();
  while (pending.length) {
    const { source, target } = pending.pop()!;
    if (!source || typeof source !== 'object' || !target || typeof target !== 'object' || visited.has(source)) continue;
    visited.add(source);
    for (const key of Object.keys(target)) {
      const original = (source as Record<string, unknown>)[key];
      if (isErrorDiagnostic(original)) (target as Record<string, unknown>)[key] = original;
      else if (original && typeof original === 'object') pending.push({ source: original, target: (target as Record<string, unknown>)[key] });
    }
  }
  return copy;
}


/** Enum facts are repository-owned text. Only captured identities contain caller/header data. */
export function redactErrorDiagnostic(diagnostic: ErrorDiagnostic, redact: (text: string) => string): ErrorDiagnostic {
  const result: { -readonly [Key in keyof ErrorDiagnostic]: ErrorDiagnostic[Key] } = { ...diagnostic };
  for (const key of identityFields) {
    const value = result[key];
    if (value !== undefined) result[key] = redact(value);
  }
  return createErrorDiagnostic(result);
}
