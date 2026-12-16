import type { SearchFields, SearchKind } from './types'

export type BuiltSearchFields = Pick<
  SearchFields,
  | 'kind'
  | 'text'
  | 'names'
  | 'location'
  | 'include'
  | 'exclude'
  | 'from'
  | 'to'
  | 'sites'
  | 'match'
  | 'link'
  | 'linkMode'
>

export type BuildSearchResult = {
  fields: BuiltSearchFields
  notes: string[]
}

type BuildOptions = {
  allowed?: Partial<Record<SearchKind, boolean>>
  now?: Date
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10)

const validYear = (year: number) => year >= 1500 && year <= 2100

const validDate = (year: number, month: number, day: number) => {
  if (!validYear(year)) return ''
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return ''
  return isoDay(date)
}

const edgeDate = (
  year: number,
  month: string | undefined,
  day: string | undefined,
  edge: 'start' | 'end',
) => {
  if (month && day) return validDate(year, Number(month), Number(day))
  if (!validYear(year)) return ''
  return edge === 'start' ? `${year}-01-01` : `${year}-12-31`
}

const shiftDay = (value: string, days: number) => {
  const date = new Date(`${value}T00:00:00.000Z`)
  if (!Number.isFinite(date.getTime())) return ''
  date.setUTCDate(date.getUTCDate() + days)
  return isoDay(date)
}

/** Rebuild a sentence after removing each pattern it matches. */
function scan(
  source: string,
  pattern: RegExp,
  handle: (match: RegExpExecArray) => boolean | void,
): string {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  const re = new RegExp(pattern.source, flags)
  let out = ''
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(source))) {
    if (handle(match) !== false) {
      out += source.slice(last, match.index) + ' '
      last = match.index + match[0].length
    }
    if (match[0].length === 0) re.lastIndex += 1
  }
  return out + source.slice(last)
}

function takeOne(source: string, pattern: RegExp): { next: string; value: string } | null {
  const match = pattern.exec(source)
  if (!match) return null
  return {
    next: source.slice(0, match.index) + ' ' + source.slice(match.index + match[0].length),
    value: (match[1] ?? '').trim(),
  }
}

const cleanTerm = (value: string) =>
  value
    .trim()
    .replace(/^["“']+|["”']+$/g, '')
    .trim()

const addTerms = (list: string[], value: string) => {
  for (const part of value.split(/[,;]/)) {
    const term = cleanTerm(part)
    if (!term) continue
    if (list.some((item) => item.toLowerCase() === term.toLowerCase())) continue
    list.push(term)
  }
}

const PAGE_MODE_RE =
  /\b(?:read|open)\s+(?:this|the)\s+page\b|\bthis\s+page\s+and\s+(?:its\s+)?links?\b|\bpage\s+and\s+(?:its\s+)?links?\b/i

const KIND_PATTERNS: [SearchKind, RegExp][] = [
  [
    'pdf',
    /\b(?:(?:recent|latest)\s+)?(?:pdfs(?:\s+(?:about|on|of))?|pdf\s+(?:files?|documents?)(?:\s+(?:about|on|of))?|pdf\s+(?:about|on|of))\b/i,
  ],
  [
    'papers',
    /\b(?:(?:recent|latest)\s+)?(?:research\s+papers?|academic\s+papers?|journal\s+articles?)(?:\s+(?:about|on|of))?\b|\b(?:(?:recent|latest)\s+)?papers?\s+(?:about|on|of)\b/i,
  ],
  [
    'oldmaps',
    /\b(?:old|historical|sanborn)\s+(?:maps(?:\s+(?:about|on|of))?|map\s+(?:about|on|of))\b/i,
  ],
  [
    'news',
    /\b(?:(?:recent|latest)\s+)?news(?:\s+(?:stories|articles?))?\s+(?:about|on|of)\b/i,
  ],
  [
    'images',
    /\b(?:(?:recent|latest)\s+)?(?:(?:images|photos|pictures)(?:\s+(?:about|on|of))?|(?:image|photo|picture)\s+(?:about|on|of))\b/i,
  ],
  [
    'videos',
    /\b(?:videos|films|movies)(?:\s+(?:about|on|of))?\b|\b(?:video|film|movie)\s+(?:about|on|of)\b/i,
  ],
  ['maps', /\bmaps(?:\s+(?:about|on|of))?\b|\bmap\s+(?:about|on|of)\b/i],
  [
    'wiki',
    /\b(?:wikipedia(?:\s+articles?)?|wiki\s+articles?|encyclopedia\s+articles?)(?:\s+(?:about|on|of))?\b/i,
  ],
  ['books', /\bbooks(?:\s+(?:about|on|of))?\b|\bbook\s+(?:about|on|of)\b/i],
]

/** Turn a typed sentence into search fields with simple, visible rules. */
export function buildFieldsFromText(raw: string, options: BuildOptions = {}): BuildSearchResult {
  const allowed = options.allowed
  const canUse = (kind: SearchKind) => kind === 'web' || allowed?.[kind] !== false
  const now = options.now ?? new Date()
  const notes: string[] = []
  let work = raw.trim()

  let kind: SearchKind = 'web'
  let text = ''
  let names = ''
  let location = ''
  const include: string[] = []
  const exclude: string[] = []
  let from = ''
  let to = ''
  let sites: SearchFields['sites'] = 'all'
  let match: SearchFields['match'] = 'meaning'
  let link = ''
  let linkMode: SearchFields['linkMode'] = 'off'

  // Labelled values: name: ..., location: ...
  const namePart = takeOne(
    work,
    /\b(?:names?|people|person|company|companies|author|authors)\s*:\s*([^;,\n]+)/i,
  )
  if (namePart) {
    names = cleanTerm(namePart.value)
    work = namePart.next
  }
  const placePart = takeOne(
    work,
    /\b(?:locations?|places?|where)\s*:\s*([^;,\n]+)/i,
  )
  if (placePart) {
    location = cleanTerm(placePart.value)
    work = placePart.next
  }

  // A web address is taken out first so its letters cannot become search words.
  const urlMatch =
    /(?:https?:\/\/|www\.)[^\s<>"']+|(?:[a-z0-9-]+\.)+(?:[a-z]{2,12})(?:\.[a-z]{2,12})?(?:\/[^\s<>"']*)?/i.exec(
      work,
    )
  if (urlMatch) {
    link = urlMatch[0].replace(/[.,;:!?)]+$/, '')
    if (!/^https?:\/\//i.test(link)) link = `https://${link}`
    linkMode = 'site'
    work = work.slice(0, urlMatch.index) + ' ' + work.slice(urlMatch.index + urlMatch[0].length)
    if (PAGE_MODE_RE.test(work)) {
      linkMode = 'page'
      work = work.replace(PAGE_MODE_RE, ' ')
    }
  }

  // Wikipedia out and trusted sites in.
  work = scan(
    work,
    /\b(?:no|without|except|excluding|skip|omit|not)\s+wikipedia(?:\s+articles?)?\b/i,
    () => {
      sites = 'nowiki'
      return true
    },
  )
  work = scan(
    work,
    /\b(?:only\s+)?(?:trusted|official|government|school|academic)\s+(?:sites?|sources?|pages?|websites?)(?:\s+only)?\b/i,
    () => {
      sites = 'trusted'
      return true
    },
  )
  work = scan(
    work,
    /\bonly\s+(?:\.?gov|\.?edu)(?:\s+(?:and|or)\s+(?:\.?gov|\.?edu))?(?:\s+(?:sites?|sources?|pages?))?\b/i,
    () => {
      sites = 'trusted'
      return true
    },
  )
  work = scan(
    work,
    /\b(?:\.gov|\.edu)\s+(?:sites?|sources?|pages?)\b/i,
    () => {
      sites = 'trusted'
      return true
    },
  )

  // Match mode.
  work = scan(
    work,
    /\b(?:use\s+|with\s+|search\s+)?exact\s+(?:words?|match|wording|phrases?)\b|\bexactly\b|\bverbatim\b/i,
    () => {
      match = 'words'
      return true
    },
  )

  // Dates: explicit ranges first, then relative windows and single limits.
  work = scan(
    work,
    /\bbetween\s+(\d{4})(?:-(\d{2})-(\d{2}))?\s+and\s+(\d{4})(?:-(\d{2})-(\d{2}))?\b/i,
    (m) => {
      const start = edgeDate(Number(m[1]), m[2], m[3], 'start')
      const end = edgeDate(Number(m[4]), m[5], m[6], 'end')
      if (!start || !end) return false
      from = start
      to = end
      return true
    },
  )
  work = scan(
    work,
    /\bfrom\s+(\d{4})(?:-(\d{2})-(\d{2}))?\s+to\s+(\d{4})(?:-(\d{2})-(\d{2}))?\b/i,
    (m) => {
      const start = edgeDate(Number(m[1]), m[2], m[3], 'start')
      const end = edgeDate(Number(m[4]), m[5], m[6], 'end')
      if (!start || !end) return false
      from = start
      to = end
      return true
    },
  )
  work = scan(work, /\b(?:past|last)\s+(year|month|week)\b/i, (m) => {
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
    const start = new Date(end)
    const unit = m[1]!.toLowerCase()
    if (unit === 'year') start.setUTCFullYear(start.getUTCFullYear() - 1)
    else if (unit === 'month') start.setUTCMonth(start.getUTCMonth() - 1)
    else start.setUTCDate(start.getUTCDate() - 7)
    from = isoDay(start)
    to = isoDay(end)
    return true
  })
  work = scan(work, /\b(?:in|during)\s+(\d{4})\b/i, (m) => {
    const year = Number(m[1])
    const start = edgeDate(year, undefined, undefined, 'start')
    const end = edgeDate(year, undefined, undefined, 'end')
    if (!start || !end) return false
    from = start
    to = end
    return true
  })
  work = scan(work, /\b(?:since|from)\s+(\d{4})(?:-(\d{2})-(\d{2}))?\b/i, (m) => {
    const start = edgeDate(Number(m[1]), m[2], m[3], 'start')
    if (!start) return false
    from = start
    return true
  })
  work = scan(work, /\bafter\s+(\d{4})(?:-(\d{2})-(\d{2}))?\b/i, (m) => {
    const year = Number(m[1])
    if (m[2] && m[3]) {
      const start = validDate(year, Number(m[2]), Number(m[3]))
      if (!start) return false
      from = shiftDay(start, 1)
      return true
    }
    const next = edgeDate(year + 1, undefined, undefined, 'start')
    if (!next) return false
    from = next
    return true
  })
  work = scan(work, /\bbefore\s+(\d{4})(?:-(\d{2})-(\d{2}))?\b/i, (m) => {
    const year = Number(m[1])
    if (m[2] && m[3]) {
      const end = validDate(year, Number(m[2]), Number(m[3]))
      if (!end) return false
      to = shiftDay(end, -1)
      return true
    }
    const previous = edgeDate(year - 1, undefined, undefined, 'end')
    if (!previous) return false
    to = previous
    return true
  })
  work = scan(
    work,
    /\b(?:until|through|up\s+to)\s+(\d{4})(?:-(\d{2})-(\d{2}))?\b/i,
    (m) => {
      const end = edgeDate(Number(m[1]), m[2], m[3], 'end')
      if (!end) return false
      to = end
      return true
    },
  )

  // Ignore words: -word, exclude: list, and not/without phrases.
  work = scan(work, /(?:^|\s)-("[^"]+"|[^\s,;]+)/g, (m) => {
    addTerms(exclude, m[1]!)
    return true
  })
  work = scan(work, /\b(?:exclude|ignore|ignoring)\s*:\s*([^;\n]+)/gi, (m) => {
    addTerms(exclude, m[1]!)
    return true
  })
  work = scan(work, /\b(?:not|without|excluding|except)\s+([^,;\n]+)/gi, (m) => {
    addTerms(exclude, m[1]!)
    return true
  })

  // Include words: include: list, then quoted phrases.
  work = scan(work, /\binclude\s*:\s*([^;\n]+)/gi, (m) => {
    addTerms(include, m[1]!)
    return true
  })
  work = scan(work, /["“]([^"”\n]+)["”]/g, (m) => {
    const phrase = cleanTerm(m[1]!)
    if (phrase && !include.some((item) => item.toLowerCase() === phrase.toLowerCase()))
      include.push(phrase)
    return true
  })

  // Find type: choose the first kind that is turned on for this account.
  for (const [candidate, pattern] of KIND_PATTERNS) {
    const found = pattern.exec(work)
    if (!found) continue
    if (!canUse(candidate)) {
      notes.push(`The ${candidate} search is turned off in Settings, so it stays in the words.`)
      break
    }
    kind = candidate
    work = work.slice(0, found.index) + ' ' + work.slice(found.index + found[0].length)
    break
  }

  text = work
    .replace(/[\s,;]+/g, ' ')
    .replace(/\s+([.!?])/g, '$1')
    .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, '')
    .trim()
  text = text.replace(/^(?:please\s+)?(?:find|search(?:\s+for)?|look\s+for|show\s+me)\s+/i, '')
  if (!text && include.length) text = include[0]!

  if (kind === 'oldmaps') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) from = from.slice(0, 4)
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) to = to.slice(0, 4)
  }
  if (from && to && from > to) notes.push('The start date is after the end date. Check the dates.')

  const placeOnly =
    (kind === 'maps' || kind === 'oldmaps' || kind === 'images') && Boolean(location)
  if (!text && !placeOnly && !(linkMode === 'page' && link)) {
    notes.push(
      linkMode === 'site' && link
        ? 'Add words to search this site, or choose Read this page and its links.'
        : 'Add some search words.',
    )
  }

  return {
    fields: {
      kind,
      text: text.slice(0, 500),
      names: names.slice(0, 200),
      location: location.slice(0, 200),
      include: include.slice(0, 12).join(', ').slice(0, 200),
      exclude: exclude.slice(0, 12).join(', ').slice(0, 200),
      from,
      to,
      sites,
      match,
      link: link.slice(0, 500),
      linkMode,
    },
    notes,
  }
}
