export class SafeError extends Error {}

export class RecoverableError extends SafeError {}

export class ResponseLimitError extends RecoverableError {}

export const GATEWAY_ERROR_CODES = [
  'video_expired', 'video_not_ready', 'video_media_limit_exceeded',
  'video_cursor_invalid', 'video_cursor_parameters_mismatch',
] as const;
export type GatewayErrorCode = typeof GATEWAY_ERROR_CODES[number];

// Only these fixed diagnostics may cross the storage response boundary.
export const STORAGE_ERROR_CODES = [
  'MissingRequiredHeader', 'InvalidHeaderValue', 'MissingRequiredQueryParameter',
  'InvalidQueryParameterValue', 'InvalidBlobType', 'InvalidRequest',
  'AuthenticationFailed', 'SignatureDoesNotMatch', 'BadDigest',
] as const;
export type StorageErrorCode = typeof STORAGE_ERROR_CODES[number];
export const STORAGE_ERROR_HEADERS = [
  'x-ms-blob-type', 'x-ms-client-request-id', 'Content-Length', 'Content-Type', 'x-ms-version',
] as const;
export type StorageErrorHeader = typeof STORAGE_ERROR_HEADERS[number];

export class RemoteError extends SafeError {
  constructor(readonly status: number, readonly stage: 'gateway' | 'storage-upload', readonly code?: GatewayErrorCode | StorageErrorCode, readonly missingHeader?: StorageErrorHeader) {
    const label = stage === 'storage-upload' ? 'Storage upload' : 'Gateway request';
    const redirect = [300, 301, 302, 303, 307, 308].includes(status);
    const header = stage === 'storage-upload' && code === 'MissingRequiredHeader' && missingHeader ? `, HeaderName: ${missingHeader}` : '';
    super(`${label} failed (HTTP ${status}${code ? `, ${code}` : ''}${header}).${redirect ? ' Redirects are refused.' : ''}${stage === 'gateway' && code === 'video_expired' ? ' Do not retry this video ID.' : ''}`);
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
