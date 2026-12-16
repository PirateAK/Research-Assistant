import { requestHeaders } from './settings'

const WORKSPACE_KEY = 'ra_workspace'

/** The id of this browser's workspace; it works even when cookies are blocked. */
export function workspaceId(): string {
  try {
    const saved = localStorage.getItem(WORKSPACE_KEY)
    if (saved && /^[a-f0-9]{32}$/.test(saved)) return saved
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
    localStorage.setItem(WORKSPACE_KEY, id)
    return id
  } catch {
    return ''
  }
}

export class ApiError extends Error {
  status: number
  body: unknown

  constructor(message: string, status: number, body: unknown) {
    super(message)
    this.status = status
    this.body = body
  }
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const workspace = workspaceId()
  const response = await fetch(url, {
    ...init,
    headers: {
      ...requestHeaders(),
      ...(workspace ? { 'x-workspace': workspace } : {}),
      ...((init?.headers as Record<string, string> | undefined) ?? {}),
    },
  })
  const body = (await response.json().catch(() => {
    throw new Error('Could not reach the app. Please try again.')
  })) as T & { error?: string }
  if (!response.ok)
    throw new ApiError(body.error || 'The request failed. Please try again.', response.status, body)
  return body
}

export function jsonPost(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

export function jsonPut(body: unknown): RequestInit {
  return {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

export function jsonPatch(body: unknown): RequestInit {
  return {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}
