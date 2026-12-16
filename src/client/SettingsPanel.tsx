import { useEffect, useState } from 'react'
import type { Filters, Session } from '../shared/types'
import { jsonPost, request } from './api'
import { emptySettings, type Settings, type Theme } from './settings'

const THEMES: { value: Theme; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

const EMPTY_FILTERS: Filters = { sites: [], keywords: [] }

/** The name of each extra search in the switch list. */
const kindName: Record<Exclude<keyof Session['allowed'], 'web'>, string> = {
  images: 'Image search',
  videos: 'Video search',
  maps: 'Map search',
  oldmaps: 'Historical map search',
  news: 'News search',
  papers: 'Research paper search',
  pdf: 'PDF search',
  wiki: 'Wikipedia search',
  books: 'Book search',
}

export function SettingsPanel({
  session,
  settings,
  theme,
  onSave,
  onTheme,
  onRefresh,
  onClose,
}: {
  session: Session
  settings: Settings
  theme: Theme
  onSave: (settings: Settings) => void
  onTheme: (theme: Theme) => void
  onRefresh: () => Promise<void>
  onClose: () => void
}) {
  const [draft, setDraft] = useState<Settings>(settings)
  const [notice, setNotice] = useState('')
  const [hasLock, setHasLock] = useState(session.settingsLocked)
  const [unlocked, setUnlocked] = useState(() => {
    if (!session.settingsLocked) return true
    try {
      return sessionStorage.getItem(`search-blocks-unlocked:${session.user?.sub ?? 'local'}`) === '1'
    } catch {
      return false
    }
  })
  const [pin, setPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [lockError, setLockError] = useState('')
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS)
  const [allowed, setAllowed] = useState(session.allowed)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [word, setWord] = useState('')
  const [site, setSite] = useState('')

  const open = unlocked

  useEffect(() => {
    if (!open || !session.user) return
    let live = true
    void (async () => {
      try {
        const result = await request<Filters>('/api/filters')
        if (live) setFilters(result)
      } catch {
        // The lists are optional; the rest of Settings still works.
      }
    })()
    return () => {
      live = false
    }
  }, [open, session.user])

  function field(key: keyof Settings) {
    return {
      value: draft[key],
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        setDraft({ ...draft, [key]: event.target.value })
      },
    }
  }

  async function unlock(event: React.FormEvent) {
    event.preventDefault()
    setLockError('')
    try {
      await request('/api/settings/pin/check', jsonPost({ pin }))
      try {
        sessionStorage.setItem(`search-blocks-unlocked:${session.user?.sub ?? 'local'}`, '1')
      } catch {
        // Unlocking still works for this panel.
      }
      setPin('')
      setUnlocked(true)
    } catch (e) {
      setLockError(e instanceof Error ? e.message : 'That PIN is not correct.')
    }
  }

  async function savePin(current: string, next: string) {
    setLockError('')
    setNotice('')
    if (next.length < 4) {
      setLockError('Use a PIN of 4 to 40 characters.')
      return
    }
    try {
      await request('/api/settings/pin', jsonPost({ pin: next, current }))
      try {
        sessionStorage.setItem(
          `search-blocks-unlocked:${session.user?.sub ?? 'local'}`,
          '1',
        )
      } catch {
        // The panel stays open for this visit.
      }
      setHasLock(true)
      setNewPin('')
      setConfirmPin('')
      setPin('')
      setNotice('PIN saved. Settings stay open in this tab.')
      await onRefresh()
    } catch (e) {
      setLockError(e instanceof Error ? e.message : 'Could not save that PIN.')
    }
  }

  async function removeLock() {
    setLockError('')
    try {
      await request('/api/settings/pin', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      })
      setHasLock(false)
      setPin('')
      setNotice('The lock is removed. Anyone can change Settings now.')
      await onRefresh()
    } catch (e) {
      setLockError(e instanceof Error ? e.message : 'Could not remove the lock.')
    }
  }

  async function toggleKind(
    kind: Exclude<keyof Session['allowed'], 'web'>,
    value: boolean,
  ) {
    setAllowed({ ...allowed, [kind]: value })
    try {
      const next = await request<Session['allowed']>(
        '/api/prefs',
        jsonPost({ kind, allowed: value }),
      )
      setAllowed(next)
      await onRefresh()
    } catch (e) {
      setLockError(e instanceof Error ? e.message : 'Could not change that search.')
      setAllowed({ ...allowed, [kind]: !value })
    }
  }

  async function addFilter(kind: 'site' | 'keyword', value: string) {
    if (!value.trim()) return
    try {
      setFilters(await request<Filters>('/api/filters', jsonPost({ kind, value })))
      if (kind === 'site') setSite('')
      else setWord('')
    } catch (e) {
      setLockError(e instanceof Error ? e.message : 'Could not add that entry.')
    }
  }

  async function removeFilter(kind: 'site' | 'keyword', value: string) {
    try {
      setFilters(
        await request<Filters>(
          `/api/filters?kind=${kind}&value=${encodeURIComponent(value)}`,
          { method: 'DELETE' },
        ),
      )
    } catch (e) {
      setLockError(e instanceof Error ? e.message : 'Could not remove that entry.')
    }
  }

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="sheet-card settings-card">
        <div className="settings-head">
          <h2>Settings</h2>
          <button type="button" className="quiet" onClick={onClose}>
            Close
          </button>
        </div>

        {!open && (
          <form className="lock-box" onSubmit={unlock}>
            <h3>Settings are locked</h3>
            <p className="settings-note">
              Enter the PIN to change keys, blocked sites or words. Ask the person who
              set the PIN.
            </p>
            <label className="field">
              <span>PIN</span>
              <input
                type="password"
                autoComplete="off"
                value={pin}
                onChange={(event) => setPin(event.target.value)}
                placeholder="Your PIN"
              />
            </label>
            {lockError && (
              <p role="alert" className="error">
                {lockError}
              </p>
            )}
            <div className="actions">
              <button type="submit" disabled={pin.length < 4}>
                Unlock
              </button>
            </div>
          </form>
        )}

        {open && (
          <>
            <h3>Keys</h3>
            <p className="settings-note">
              Keys stay in this browser. The app sends them to its own server with each
              request, and the server uses them for that request only. Empty fields use the
              server keys, if any.
            </p>
            {session.user && !session.owner && (
              <p className="settings-note">
                The server keys are private to the site owner. Make a free key at{" "}
                <a href="https://exa.ai" target="_blank" rel="noreferrer">
                  exa.ai
                </a>
                , paste it in <strong>Search key</strong> and press <strong>Save keys</strong>.
              </p>
            )}
            <label className="field">
              <span>
                Search key (Exa) — {session.keys.search ? 'server key set' : 'needed for web search'}
              </span>
              <input
                type="password"
                autoComplete="off"
                placeholder={session.keys.search ? 'Server key is already set' : 'Paste your Exa key'}
                {...field('exa')}
              />
            </label>
            <label className="field">
              <span>
                Refine search key (Tavily) — optional
                {session.keys.tavily ? ' · server key set' : ''}
              </span>
              <input
                type="password"
                autoComplete="off"
                placeholder={
                  session.keys.tavily
                    ? 'Server key is already set'
                    : 'Paste your Tavily key (optional)'
                }
                {...field('tavily')}
              />
            </label>
            <p className="hint">
              Used only by <strong>Refine this search</strong> to find extra blocks from a
              second source. Make a free key at{" "}
              <a href="https://www.tavily.com" target="_blank" rel="noreferrer">
                tavily.com
              </a>
              .
            </p>
            <label className="field">
              <span>
                Image key (Google Vision) — {session.keys.image ? 'server key set' : 'needed for image search'}
              </span>
              <input
                type="password"
                autoComplete="off"
                placeholder={
                  session.keys.image ? 'Server key is already set' : 'Paste your Vision key'
                }
                {...field('vision')}
              />
            </label>
            <label className="field">
              <span>
                Email key (Resend) — {session.keys.email ? 'server key set' : 'needed to send email'}
              </span>
              <input
                type="password"
                autoComplete="off"
                placeholder={session.keys.email ? 'Server key is already set' : 'Paste your Resend key'}
                {...field('resend')}
              />
            </label>
            <label className="field">
              <span>Send reports from</span>
              <input
                placeholder="Research Assistant <onboarding@resend.dev>"
                {...field('mailFrom')}
              />
            </label>
            <div className="actions">
              <button
                type="button"
                onClick={() => {
                  onSave(draft)
                  setNotice('Saved in this browser.')
                }}
              >
                Save keys
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  const next = { ...emptySettings }
                  setDraft(next)
                  onSave(next)
                  setNotice('Saved keys removed from this browser.')
                }}
              >
                Clear saved keys
              </button>
            </div>

            <h3>Blocked sites and words</h3>
            <p className="settings-note">
              New searches leave out these sites and any result that has one of these
              words.
            </p>
            <button
              type="button"
              className="quiet block-toggle"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen((openList) => !openList)}
            >
              {filtersOpen ? 'Hide list' : 'Show list'} ·{' '}
              {filters.sites.length + filters.keywords.length} blocked
            </button>
            {filtersOpen && (
              <div className="block-lists">
                <h4>Sites</h4>
                {filters.sites.length ? (
                  <ul className="filter-list">
                    {filters.sites.map((entry) => (
                      <li key={entry}>
                        <span>{entry}</span>
                        <button
                          type="button"
                          className="link danger"
                          onClick={() => void removeFilter('site', entry)}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="hint">No sites blocked. Use Block site under a block.</p>
                )}
                <form
                  className="filter-add"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void addFilter('site', site)
                  }}
                >
                  <input
                    value={site}
                    onChange={(event) => setSite(event.target.value)}
                    placeholder="Add a site, e.g. example.com"
                    aria-label="Add a site"
                  />
                  <button type="submit" className="secondary" disabled={!site.trim()}>
                    Add
                  </button>
                </form>

                <h4>Words</h4>
                {filters.keywords.length ? (
                  <ul className="filter-list">
                    {filters.keywords.map((entry) => (
                      <li key={entry}>
                        <span>{entry}</span>
                        <button
                          type="button"
                          className="link danger"
                          onClick={() => void removeFilter('keyword', entry)}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="hint">No words blocked.</p>
                )}
                <form
                  className="filter-add"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void addFilter('keyword', word)
                  }}
                >
                  <input
                    value={word}
                    onChange={(event) => setWord(event.target.value)}
                    placeholder="Add a word or phrase"
                    aria-label="Add a blocked word"
                  />
                  <button type="submit" className="secondary" disabled={!word.trim()}>
                    Add
                  </button>
                </form>
              </div>
            )}

            <h3>Searches you allow</h3>
            <p className="settings-note">
              Turn a search off to remove it from the Find list. Web page search always
              stays on.
            </p>
            <div className="switch-list">
              {(
                [
                  'images',
                  'videos',
                  'maps',
                  'oldmaps',
                  'news',
                  'papers',
                  'pdf',
                  'wiki',
                  'books',
                ] as const
              ).map((kind) => (
                <label key={kind} className="inline toggle">
                  <input
                    type="checkbox"
                    checked={allowed[kind]}
                    onChange={(event) => void toggleKind(kind, event.target.checked)}
                  />
                  <span>{kindName[kind]}</span>
                </label>
              ))}
            </div>

            <h3>Settings lock</h3>
            {hasLock ? (
              <>
                <p className="settings-note">
                  A PIN protects Settings on this account. Settings stay open in this tab
                  until you close it.
                </p>
                <div className="row">
                  <label className="field">
                    <span>Current PIN</span>
                    <input
                      type="password"
                      autoComplete="off"
                      value={pin}
                      onChange={(event) => setPin(event.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>New PIN</span>
                    <input
                      type="password"
                      autoComplete="off"
                      value={newPin}
                      onChange={(event) => setNewPin(event.target.value)}
                    />
                  </label>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    disabled={newPin.length < 4 || pin.length < 4}
                    onClick={() => void savePin(pin, newPin)}
                  >
                    Change PIN
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={pin.length < 4}
                    onClick={() => void removeLock()}
                  >
                    Remove lock
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="settings-note">
                  Set a PIN to stop other people changing Settings on this account. Keep
                  the PIN safe: a forgotten PIN has to be removed from the database.
                </p>
                <div className="row">
                  <label className="field">
                    <span>New PIN</span>
                    <input
                      type="password"
                      autoComplete="off"
                      value={newPin}
                      onChange={(event) => setNewPin(event.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>Repeat PIN</span>
                    <input
                      type="password"
                      autoComplete="off"
                      value={confirmPin}
                      onChange={(event) => setConfirmPin(event.target.value)}
                    />
                  </label>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    disabled={
                      newPin.length < 4 || newPin !== confirmPin
                    }
                    onClick={() => void savePin('', newPin)}
                  >
                    Lock Settings
                  </button>
                </div>
                {confirmPin && newPin !== confirmPin && (
                  <p className="hint">The two PINs do not match.</p>
                )}
              </>
            )}

            {lockError && (
              <p role="alert" className="error">
                {lockError}
              </p>
            )}
            {notice && <p className="notice">{notice}</p>}

            <h3>Account</h3>
            {session.user ? (
              <p className="settings-note">
                {session.mode === 'local'
                  ? 'Local preview on this computer. Nothing is sent to a Freebuff account.'
                  : session.mode === 'guest'
                    ? 'This browser only. Your work is saved for this browser, not to a Freebuff account. Sign in to use it on other devices.'
                    : `Signed in as ${session.user.name || session.user.email || 'your account'}${
                      session.user.email && session.user.name ? ` (${session.user.email})` : ''
                    }.`}
              </p>
            ) : (
              <p className="settings-note">
                {session.mode === 'freebuff'
                  ? 'Not signed in. Your work is saved in this browser.'
                  : 'This app has no sign-in set up. It runs with the local preview account.'}
              </p>
            )}
            {session.mode === 'freebuff' && (
              <p className="settings-note">
                Server keys: {session.owner ? 'used for this account' : 'not used for this account'}
                {session.user ? ` · account id ${session.user.sub}` : ''}
              </p>
            )}
            {session.mode === 'guest' && (
              <p className="settings-note">
                No account is needed. To use this work on another device, use the Invite
                link on the workspace.
              </p>
            )}
            {session.mode === 'freebuff' && session.user && (
              <form method="post" action="/auth/freebuff/signout">
                <button type="submit" className="secondary">
                  Sign out
                </button>
              </form>
            )}

            <h3>Appearance</h3>
            <div className="theme-row" role="group" aria-label="Theme">
              {THEMES.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={theme === option.value ? 'on' : ''}
                  aria-pressed={theme === option.value}
                  onClick={() => onTheme(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <h3>Where your data lives</h3>
            <p className="settings-note">
              Searches, blocks, reports and images are saved by this app on the computer that
              runs it. Only the searches leave the computer: text to Exa, text to Tavily when
              you refine a search, images to Google Vision, and the report to Resend when you
              send email. You can keep it local at 127.0.0.1. Publishing is optional.
            </p>
          </>
        )}
      </div>
    </div>
  )
}
