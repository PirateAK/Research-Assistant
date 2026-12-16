// Fills for older iPad Safari run before React and the app.
import './polyfills'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Session } from '../shared/types'
import { Workspace } from './App'
import { Builder } from './builder/Builder'
import { InviteDialog } from './InviteDialog'
import { ReportView } from './Report'
import { SettingsPanel } from './SettingsPanel'
import { ShareView } from './ShareView'
import { TemplateEditor, TemplateList } from './templates/Templates'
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
import './builder.css'
import './print'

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
  const buildId = path.startsWith('/build/')
    ? decodeURIComponent(path.slice('/build/'.length))
    : ''
  const templateId = path.startsWith('/templates/')
    ? decodeURIComponent(path.slice('/templates/'.length))
    : ''
  const templateList = path === '/templates' || path === '/templates/'
  const shareToken = path.startsWith('/share/')
    ? decodeURIComponent(path.slice('/share/'.length))
    : ''

  // A teacher opens a read-only page with no top bar and no settings.
  if (shareToken) return <ShareView token={shareToken} />

  const body = buildId ? (
    <Builder reportId={buildId} />
  ) : reportId ? (
    <ReportView reportId={reportId} />
  ) : templateList ? (
    <TemplateList />
  ) : templateId ? (
    <TemplateEditor templateId={templateId} />
  ) : null

  return (
    <>
      <header className="topbar">
        <a className="wordmark" href="/">
          <img className="wordmark-mark" src="/icon.png" alt="" width={30} height={30} />
          Research Assistant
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
      ) : body ? (
        body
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
