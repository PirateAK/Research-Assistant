import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Session } from '../shared/types'
import { Workspace } from './App'
import { ReportView } from './Report'
import { InviteDialog } from './InviteDialog'
import { SettingsPanel } from './SettingsPanel'
import { request } from './api'
import {
  applyTheme,
  loadSettings,
  loadTheme,
  saveSettings,
  saveTheme,
  type Settings,
  type Theme,
} from './settings'
import './style.css'

function Root() {
  const [session, setSession] = useState<Session | null>(null)
  const [error, setError] = useState('')
  const [settings, setSettings] = useState<Settings>(loadSettings)
  const [theme, setTheme] = useState<Theme>(loadTheme)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const current = await request<Session>('/api/session')
        if (live) setSession(current)
      } catch (e) {
        if (live)
          setError(e instanceof Error ? e.message : 'Could not load the app.')
      }
    })()
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    applyTheme(theme)
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const listener = () => applyTheme(theme)
    media.addEventListener('change', listener)
    return () => media.removeEventListener('change', listener)
  }, [theme])

  async function refreshSession() {
    try {
      setSession(await request<Session>('/api/session'))
    } catch {
      // The panel keeps its own copy of the lock state.
    }
  }

  function saveUserSettings(next: Settings) {
    saveSettings(next)
    setSettings(next)
  }

  function chooseTheme(next: Theme) {
    saveTheme(next)
    setTheme(next)
  }

  const path = window.location.pathname
  const reportId = path.startsWith('/report/')
    ? decodeURIComponent(path.slice('/report/'.length))
    : ''

  return (
    <>
      <header className="topbar">
        <a className="wordmark" href="/">
          Search Blocks
        </a>
        <div className="account">
          {session?.mode === 'local' ? (
            <span className="badge">Local preview</span>
          ) : session?.user ? (
            <span>{session.user.name || session.user.email || 'Signed in'}</span>
          ) : null}
          {session?.user && (
            <button
              type="button"
              className="quiet"
              onClick={() => setInviteOpen(true)}
            >
              Invite
            </button>
          )}
          <button
            type="button"
            className="quiet"
            onClick={() => setSettingsOpen(true)}
          >
            Settings
          </button>
        </div>
      </header>
      {error && (
        <p role="alert" className="error global">
          {error}
        </p>
      )}
      {!session ? (
        <main>
          <p className="empty">Loading your workspace…</p>
        </main>
      ) : reportId ? (
        <ReportView reportId={reportId} />
      ) : (
        <Workspace session={session} settings={settings} />
      )}
      {settingsOpen && session && (
        <SettingsPanel
          session={session}
          settings={settings}
          theme={theme}
          onSave={saveUserSettings}
          onTheme={chooseTheme}
          onRefresh={refreshSession}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {inviteOpen && session && (
        <InviteDialog
          session={session}
          settings={settings}
          onClose={() => setInviteOpen(false)}
        />
      )}
    </>
  )
}

createRoot(document.getElementById('root')!).render(<Root />)
