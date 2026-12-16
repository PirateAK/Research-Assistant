import { useState } from 'react'
import type { Session } from '../shared/types'
import { jsonPost, request } from './api'
import type { Settings } from './settings'

export function InviteDialog({
  session,
  settings,
  onClose,
}: {
  session: Session
  settings: Settings
  onClose: () => void
}) {
  const canEmail = Boolean(settings.resend) || session.keys.email
  const [to, setTo] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function send(event: React.FormEvent) {
    event.preventDefault()
    if (sending || !canEmail) return
    setSending(true)
    setError('')
    setNotice('')
    try {
      const result = await request<{ message: string }>('/api/invite', jsonPost({ to }))
      setNotice(result.message)
      setTo('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The email was not sent.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="Send the app">
      <div className="sheet-card">
        <h2>Send the app to a friend</h2>
        <p className="hint">
          We email a link to Research Assistant. The other student can open it and use the app too.
        </p>
        {!canEmail && (
          <p className="hint warn">Email needs a Resend key in Settings.</p>
        )}
        {session.mode === 'local' && (
          <p className="hint warn">
            This is a local copy. The link works only while this computer runs the app. Publish
            the app to send a link that works for anyone.
          </p>
        )}
        <form onSubmit={send} className="email-form">
          <label className="field">
            <span>Email address</span>
            <input
              type="email"
              required
              value={to}
              disabled={!canEmail}
              onChange={(event) => setTo(event.target.value)}
              placeholder="friend@example.com"
            />
          </label>
          <div className="actions">
            <button disabled={sending || !canEmail || !to.trim()}>
              {sending ? 'Sending…' : 'Send link'}
            </button>
            <button type="button" className="quiet" onClick={onClose}>
              Close
            </button>
          </div>
        </form>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {notice && <p className="notice">{notice}</p>}
      </div>
    </div>
  )
}
