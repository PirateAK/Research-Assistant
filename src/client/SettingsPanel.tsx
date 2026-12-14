import { useState } from 'react'
import type { Session } from '../shared/types'
import { emptySettings, type Settings, type Theme } from './settings'

const THEMES: { value: Theme; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

export function SettingsPanel({
  session,
  settings,
  theme,
  onSave,
  onTheme,
  onClose,
}: {
  session: Session
  settings: Settings
  theme: Theme
  onSave: (settings: Settings) => void
  onTheme: (theme: Theme) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<Settings>(settings)
  const [notice, setNotice] = useState('')

  function field(key: keyof Settings) {
    return {
      value: draft[key],
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        setDraft({ ...draft, [key]: event.target.value })
      },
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
          <span>Search key (Exa) — {session.keys.search ? 'server key set' : 'needed for web search'}</span>
          <input
            type="password"
            autoComplete="off"
            placeholder={session.keys.search ? 'Server key is already set' : 'Paste your Exa key'}
            {...field('exa')}
          />
        </label>
        <label className="field">
          <span>Image key (Google Vision) — {session.keys.image ? 'server key set' : 'needed for image search'}</span>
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
          <span>Email key (Resend) — {session.keys.email ? 'server key set' : 'needed to send email'}</span>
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
            placeholder="Search Blocks <onboarding@resend.dev>"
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
        {notice && <p className="notice">{notice}</p>}

        <h3>Account</h3>
        {session.user ? (
          <p className="settings-note">
            {session.mode === 'local'
              ? 'Local preview on this computer. Nothing is sent to a Freebuff account.'
              : `Signed in as ${session.user.name || session.user.email || 'your account'}${session.user.email && session.user.name ? ` (${session.user.email})` : ''}.`}
          </p>
        ) : (
          <p className="settings-note">
            {session.mode === 'freebuff'
              ? 'Not signed in. Sign in from the workspace to keep searches and reports.'
              : 'This app has no sign-in set up. It runs with the local preview account.'}
          </p>
        )}
        {session.mode === 'freebuff' && (
          <p className="settings-note">
            Server keys: {session.owner ? 'used for this account' : 'not used for this account'}
            {session.user ? ` · account id ${session.user.sub}` : ''}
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
          runs it. Only the searches leave the computer: text to Exa, images to Google
          Vision, and the report to Resend when you send email. You can keep it local at
          127.0.0.1. Publishing is optional.
        </p>
      </div>
    </div>
  )
}
