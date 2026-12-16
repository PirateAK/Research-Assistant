import { createApp } from './app'
import {
  GUEST_COOKIE,
  getAuth,
  guestCookie,
  guestCookieId,
  guestHeaderId,
  newGuestId,
  signInProblemPage,
  type Env,
} from './auth'

/** The request, with one more cookie for the handlers behind it. */
function withCookie(request: Request, cookie: string): Request {
  const headers = new Headers(request.headers)
  const old = headers.get('cookie')
  headers.set('cookie', old ? `${old}; ${cookie}` : cookie)
  return new Request(request, { headers })
}

/** The response, with one more Set-Cookie header. */
function withSetCookie(response: Response, cookie: string): Response {
  const headers = new Headers(response.headers)
  headers.append('set-cookie', cookie)
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

const app = createApp()
export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    try {
      const handler = (req: Request) =>
        Promise.resolve(app.fetch(req, env, ctx))
      const auth = getAuth(env)
      const url = new URL(request.url)
      // A browser with no Freebuff session gets its own workspace, kept by a
      // cookie. It is not an account, and the page says so.
      const headerId = guestHeaderId(request)
      const cookieId = guestCookieId(request)
      // A header id wins, and the cookie follows it, so a page load and an API
      // call never end up in two different workspaces.
      const known = headerId ?? cookieId
      const mint =
        known !== cookieId &&
        (url.pathname === '/' ||
          url.pathname.startsWith('/build/') ||
          url.pathname.startsWith('/report/') ||
          url.pathname.startsWith('/api/'))
      const id = known ?? newGuestId()
      const forwarded = mint ? withCookie(request, `${GUEST_COOKIE}=${id}`) : request
      // SDK auth routes and refreshed cookies run before static assets.
      const response = await (auth ? auth.wrap(handler)(forwarded) : handler(forwarded))
      // Send the cookie too, so a browser that allows cookies keeps the id.
      const withWorkspace = mint
        ? withSetCookie(response, guestCookie(id, url.protocol === 'https:'))
        : response
      // A failed sign-in must offer a way back, not a dead end.
      if (
        auth &&
        withWorkspace.status === 400 &&
        url.pathname === '/auth/freebuff/callback'
      ) {
        const message = await withWorkspace.text()
        return signInProblemPage(message, withWorkspace.headers)
      }
      return withWorkspace
    } catch {
      return Response.json(
        { error: 'Sign-in setup is unavailable. Please try again later.' },
        {
          status: 503,
          headers: { 'Cache-Control': 'private, no-store' },
        },
      )
    }
  },
}
