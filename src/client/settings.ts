export type Settings = {
  exa: string
  tavily: string
  vision: string
  resend: string
  mailFrom: string
}

export type Theme = 'system' | 'light' | 'dark'

export const emptySettings: Settings = {
  exa: '',
  tavily: '',
  vision: '',
  resend: '',
  mailFrom: '',
}

const SETTINGS_KEY = 'search-blocks-keys'
const THEME_KEY = 'search-blocks-theme'

const read = (key: string): string => {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

export function loadSettings(): Settings {
  try {
    const raw = read(SETTINGS_KEY)
    if (!raw) return { ...emptySettings }
    const value = JSON.parse(raw) as Partial<Settings>
    return {
      exa: typeof value.exa === 'string' ? value.exa : '',
      tavily: typeof value.tavily === 'string' ? value.tavily : '',
      vision: typeof value.vision === 'string' ? value.vision : '',
      resend: typeof value.resend === 'string' ? value.resend : '',
      mailFrom: typeof value.mailFrom === 'string' ? value.mailFrom : '',
    }
  } catch {
    return { ...emptySettings }
  }
}

export function saveSettings(settings: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // A full or blocked storage space must not break the app.
  }
}

export function requestHeaders(): Record<string, string> {
  const settings = loadSettings()
  const headers: Record<string, string> = {}
  if (settings.exa) headers['x-search-key'] = settings.exa
  if (settings.tavily) headers['x-tavily-key'] = settings.tavily
  if (settings.vision) headers['x-vision-key'] = settings.vision
  if (settings.resend) headers['x-email-key'] = settings.resend
  if (settings.mailFrom) headers['x-mail-from'] = settings.mailFrom
  return headers
}

export function loadTheme(): Theme {
  const value = read(THEME_KEY)
  return value === 'light' || value === 'dark' ? value : 'system'
}

export function saveTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    // Keep the chosen theme for this page even if storage is blocked.
  }
}

export function applyTheme(theme: Theme) {
  const dark =
    theme === 'dark' ||
    (theme === 'system' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
}
