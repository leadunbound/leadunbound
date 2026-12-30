export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data?.error ?? data ?? {};
    throw new ApiError(response.status, error.code ?? 'request_failed', error.message ?? 'Request failed');
  }
  // Screens that summarise records (the setup steps) read them again after a change.
  if (method !== 'GET' && typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGED));
  return data as T;
}

export const CHANGED = 'osp:changed';

export interface Me {
  user: { id: string; name: string; email: string };
  workspaces: { id: string; name: string; role: 'owner' | 'admin' | 'member'; deletionAt: string | null }[];
}
