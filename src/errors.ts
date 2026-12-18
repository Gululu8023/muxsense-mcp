export class SafeError extends Error {}

export class RecoverableError extends SafeError {}

export type GatewayErrorCode = 'video_expired' | 'video_not_ready';

export class RemoteError extends SafeError {
  constructor(readonly status: number, readonly code?: GatewayErrorCode) {
    super(`Remote request failed (HTTP ${status}${code ? `, ${code}` : ''}); redirects are refused.`);
  }

  get retryable(): boolean { return this.status === 408 || this.status === 429 || this.status >= 500; }
}

export function isRecoverable(error: unknown): boolean {
  return error instanceof RecoverableError || (error instanceof RemoteError && error.retryable);
}

export function fail(message: string): never {
  throw new SafeError(message);
}

// Never surface OS, URL, header, response-body or SDK errors: they may contain
// local paths, presigned links, credentials, or the user's media.
export function safeMessage(error: unknown): string {
  return error instanceof SafeError ? error.message : 'Operation failed safely. Check configuration or retry.';
}

export function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) fail('Operation cancelled or timed out.');
}
