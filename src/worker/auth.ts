import { createFreebuffAuth } from '@freebuff/auth'
import type { FreebuffAuth, FreebuffUser } from '@freebuff/auth'

export type Env = {
  ASSETS: Fetcher
  DB?: D1Database
  FILES?: R2Bucket
  EXA_API_KEY?: string
  TAVILY_API_KEY?: string
  GOOGLE_VISION_API_KEY?: string
  RESEND_API_KEY?: string
  MAIL_FROM?: string
  FREEBUFF_CLIENT_ID?: string
  FREEBUFF_ISSUER?: string
  APP_ORIGIN?: string
  /** The account that may use the server keys. Comma separated lists. */
  OWNER_SUB?: string
  OWNER_EMAIL?: string
}

/**
 * The server keys belong to the site owner. Every other account brings its own
 * key in Settings.
 */
export function isOwner(
  user: { sub: string; email?: string } | null,
  env: Env,
): boolean {
  if (!user) return false
  const list = (value: string | undefined) =>
    (value ?? '')
      .toLowerCase()
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
  if (list(env.OWNER_SUB).includes(user.sub.toLowerCase())) return true
  const email = user.email?.toLowerCase()
  return Boolean(email && list(env.OWNER_EMAIL).includes(email!))
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** The cookie that keeps a workspace for this browser when no account exists. */
export const GUEST_COOKIE = 'ra_workspace'
/** A browser that blocks cookies can send the same id in this header. */
export const WORKSPACE_HEADER = 'x-workspace'
const GUEST_ID = /^[a-f0-9]{32}$/

/** The workspace id the browser sent in a header, if any. */
export function guestHeaderId(request: Request): string | null {
  const header = request.headers.get(WORKSPACE_HEADER)?.trim() ?? ''
  return GUEST_ID.test(header) ? header : null
}

/** The workspace id the browser sent in its cookie, if any. */
export function guestCookieId(request: Request): string | null {
  const raw = request.headers.get('cookie')
  if (!raw) return null
  for (const part of raw.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() !== GUEST_COOKIE) continue
    const value = part.slice(index + 1).trim()
    return GUEST_ID.test(value) ? value : null
  }
  return null
}

/** The workspace id in this request, when the browser sent one. */
export function guestId(request: Request): string | null {
  return guestHeaderId(request) ?? guestCookieId(request)
}

/** True for the browser-only workspace identity, not a Freebuff account. */
export function isGuestUser(user: { sub: string } | null): boolean {
  return Boolean(user && /^guest-[a-f0-9]{32}$/.test(user.sub))
}

/** A new workspace id for this browser. */
export function newGuestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** The cookie that keeps the workspace after this visit. */
export function guestCookie(id: string, secure: boolean): string {
  return `${GUEST_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure ? '; Secure' : ''}`
}

/** The workspace of this browser, when the request carries its cookie. */
export function guestUser(request: Request): FreebuffUser | null {
  const id = guestId(request)
  return id ? { sub: `guest-${id}`, name: 'This browser' } : null
}

export function isLocalPreview(request: Request, env: Env): boolean {
  return (
    !env.FREEBUFF_CLIENT_ID &&
    !env.APP_ORIGIN &&
    LOOPBACK.has(new URL(request.url).hostname)
  )
}

let cached: { key: string; auth: FreebuffAuth } | undefined

export function getAuth(env: Env): FreebuffAuth | null {
  if (!env.FREEBUFF_CLIENT_ID || !env.APP_ORIGIN) return null
  // The canonical origin comes from Sites, never from a request Host header.
  const origin = new URL(env.APP_ORIGIN)
  const key = JSON.stringify([
    env.FREEBUFF_CLIENT_ID,
    env.FREEBUFF_ISSUER,
    env.APP_ORIGIN,
  ])
  if (cached?.key !== key) {
    cached = {
      key,
      auth: createFreebuffAuth({
        clientId: env.FREEBUFF_CLIENT_ID,
        issuer: env.FREEBUFF_ISSUER || undefined,
        baseUrl: env.APP_ORIGIN,
        allowInsecureLocalhost:
          origin.protocol === 'http:' && LOOPBACK.has(origin.hostname),
      }),
    }
  }
  return cached.auth
}

export async function currentUser(
  request: Request,
  env: Env,
): Promise<FreebuffUser | null> {
  const auth = getAuth(env)
  // A Freebuff account always wins. Without one, the student keeps working in
  // this browser, so no sign-in detour stands between them and the page.
  if (auth) {
    try {
      const user = await auth.getUser(request)
      if (user) return user
    } catch {
      // A stale or broken session must not shut the workspace.
    }
    return guestUser(request)
  }
  // A single preview identity keeps first run usable without provisioning.
  // This fallback never applies on a hosted origin or to incomplete auth config.
  if (isLocalPreview(request, env)) return { sub: 'local-preview', name: 'Local preview' }
  return guestUser(request)
}

export function signInProblemPage(message: string, headers: Headers): Response {
  const text = message.replace(/[&<>]/g, (letter) =>
    letter === '&' ? '&amp;' : letter === '<' ? '&lt;' : '&gt;',
  )
  const next = new Headers(headers)
  next.set('Content-Type', 'text/html; charset=utf-8')
  next.set('Cache-Control', 'private, no-store')
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign-in did not finish — Research Assistant</title>
<link rel="icon" href="/icon.png">
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Georgia, serif;
    background: #f6f4ee; color: #23281f; }
  main { max-width: 34rem; }
  h1 { font-size: 1.5rem; line-height: 1.25; margin: 0 0 0.75rem; }
  p { font-size: 1rem; line-height: 1.6; margin: 0 0 1rem; }
  .button { display: inline-flex; align-items: center; justify-content: center;
    min-height: 44px; padding: 0 1.1rem; border-radius: 999px;
    background: #23281f; color: #fbf9f3; text-decoration: none; font-weight: 600; }
  .button + .button { margin-left: 0.5rem; }
  .quiet { border: 1px solid #c9c6bb; background: transparent; color: inherit; }
  .note { margin-top: 1.5rem; font-size: 0.875rem; color: #5c6157; }
</style>
</head>
<body>
<main>
  <h1>Sign-in did not finish</h1>
  <p>${text}</p>
  <p>The app is still here. Your work is not lost.</p>
  <a class="button" href="/">Back to the app</a>
  <a class="button quiet" href="/auth/freebuff/signin?returnTo=%2F">Sign in again</a>
  <p class="note">If sign-in keeps failing, allow cookies for this site, or open it in a normal browser window rather than a preview panel.</p>
</main>
</body>
</html>`
  return new Response(body, { status: 400, headers: next })
}

export function appOrigin(request: Request, env: Env): string | null {
  return (
    env.APP_ORIGIN ||
    (isLocalPreview(request, env) ? new URL(request.url).origin : null)
  )
}
