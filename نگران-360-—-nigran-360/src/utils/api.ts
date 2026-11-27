export type SimulatedNetworkMode = 'online' | 'offline' | 'timeout';

// Auth token is held strictly in JS memory (never in localStorage or sessionStorage).
// Browser refresh recovery uses the server's HttpOnly session cookie with CSRF header verification.
let inMemoryToken: string | null = null;
let simulatedMode: SimulatedNetworkMode = 'online';

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function setSimulatedNetworkMode(mode: SimulatedNetworkMode): void {
  simulatedMode = mode;
}

export function getSimulatedNetworkMode(): SimulatedNetworkMode {
  return simulatedMode;
}

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  isNetworkError: boolean;

  constructor(message: string, status: number, code: string, details?: unknown, isNetworkError = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.isNetworkError = isNetworkError;
  }
}

export async function apiRequest<T = any>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    respectSimulator?: boolean;
  } = {}
): Promise<T> {
  const { method = 'GET', body, respectSimulator = false } = options;

  if (respectSimulator) {
    if (simulatedMode === 'offline' || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      throw new ApiError(
        'Network connection unavailable. Your changes are preserved locally and queued for sync.',
        0,
        'NETWORK_OFFLINE',
        undefined,
        true
      );
    }
    if (simulatedMode === 'timeout') {
      await new Promise((r) => setTimeout(r, 450));
      throw new ApiError(
        'Request timed out before server acknowledgement. Retry queued safely with idempotency key.',
        504,
        'REQUEST_TIMEOUT',
        undefined,
        true
      );
    }
  }

  const headers: Record<string, string> = {
    'X-Requested-With': 'Nigran360',
  };
  if (inMemoryToken) {
    headers['Authorization'] = `Bearer ${inMemoryToken}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'include',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(
      'Unable to reach server. Check your internet connection.',
      0,
      'NETWORK_UNREACHABLE',
      undefined,
      true
    );
  }

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : await response.text();

  if (!response.ok) {
    const errObj = typeof data === 'object' && data !== null ? (data as any) : {};
    throw new ApiError(
      errObj.message || `Request failed (${response.status})`,
      response.status,
      errObj.error || 'HTTP_ERROR',
      errObj,
      response.status >= 500
    );
  }

  return data as T;
}

export async function downloadProtectedPdf(path: string, fallbackFilename: string): Promise<string | null> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'Nigran360',
  };
  if (inMemoryToken) {
    headers['Authorization'] = `Bearer ${inMemoryToken}`;
  }

  const response = await fetch(path, {
    method: 'GET',
    headers,
    credentials: 'include',
  });

  if (!response.ok) {
    let msg = 'Failed to generate PDF report.';
    try {
      const err = await response.json();
      msg = err.message || msg;
    } catch {
      // ignore
    }
    throw new ApiError(msg, response.status, 'PDF_ERROR');
  }

  const verificationCode = response.headers.get('X-Verification-Code');
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return verificationCode;
}
