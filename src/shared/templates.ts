/** A report template: empty fields the student types into. */

export type FieldType = 'text' | 'long' | 'number' | 'date' | 'table' | 'image'

/** The evidence a field asks the student to add. */
export type EvidenceKind = 'none' | 'number' | 'quote' | 'photo'

export type TemplateField = {
  id: string
  label: string
  type: FieldType
  /** One line that says what to write. */
  hint: string
  /** Grey guide text inside the empty box. Never prints. */
  placeholder?: string
  /** Word target. Not a limit. */
  words?: number
  required?: boolean
  /** One tick the student can mark for this field. */
  checklist?: string[]
  /** What kind of evidence belongs in this field. */
  evidence?: EvidenceKind
  /** A table needs its column names. */
  columns?: string[]
}

/** A fixed box on the page: title, name block, page number. */
export type TemplatePart = {
  id: string
  type: 'title' | 'nameBlock' | 'pageNumber' | 'divider'
  label: string
  xMm: number
  yMm: number
  wMm: number
  hMm: number
  align: 'left' | 'center' | 'right'
  fontSize: number
  bold: boolean
}

export type Template = {
  id: string
  name: string
  purpose: string
  style: 'plain' | 'school'
  builtin?: boolean
  fields: TemplateField[]
  parts: TemplatePart[]
  marginMm: number
}

export const FIELD_TYPES: FieldType[] = ['text', 'long', 'number', 'date', 'table', 'image']

export const fieldTypeName: Record<FieldType, string> = {
  text: 'Short text',
  long: 'Paragraph',
  number: 'Number',
  date: 'Date',
  table: 'Table',
  image: 'Photo',
}

export const defaultParts = (): TemplatePart[] => [
  {
    id: 'title',
    type: 'title',
    label: 'Title',
    xMm: 20,
    yMm: 18,
    wMm: 170,
    hMm: 16,
    align: 'left',
    fontSize: 20,
    bold: true,
  },
  {
    id: 'nameblock',
    type: 'nameBlock',
    label: 'Name, date, course',
    xMm: 20,
    yMm: 38,
    wMm: 170,
    hMm: 9,
    align: 'left',
    fontSize: 10,
    bold: false,
  },
  {
    id: 'pageno',
    type: 'pageNumber',
    label: 'Page number',
    xMm: 20,
    yMm: 277,
    wMm: 170,
    hMm: 6,
    align: 'center',
    fontSize: 9,
    bold: false,
  },
]

const f = (
  id: string,
  label: string,
  type: FieldType,
  words: number,
  hint: string,
  extra: Partial<TemplateField> = {},
): TemplateField => ({
  id,
  label,
  type,
  hint,
  words,
  required: true,
  evidence: 'none',
  ...extra,
})

const research: Template = {
  id: 'research',
  name: 'Research report',
  purpose: 'Explain an investigation and what it found.',
  style: 'plain',
  builtin: true,
  marginMm: 20,
  parts: defaultParts(),
  fields: [
    f('question', 'Question', 'long', 30, 'One sentence. What do you want to find out?', {
      placeholder: 'Your question, in one sentence.',
      checklist: ['My question asks one thing'],
    }),
    f('background', 'Background', 'long', 200, 'What did you know before? What do others say?', {
      checklist: ['I defined two key terms'],
    }),
    f('method', 'Method', 'long', 150, 'How did you gather evidence?', {
      checklist: ['I said where my data came from'],
    }),
    f('findings', 'Findings', 'long', 350, 'What did you find? Facts, one per paragraph.', {
      checklist: ['Every claim has a [number]'],
    }),
    f('discussion', 'Discussion', 'long', 250, 'What does it mean? Where do sources disagree?', {
      checklist: ['I compared two sources'],
    }),
    f('conclusion', 'Conclusion', 'long', 120, 'Answer the question. Add one next step.', {
      checklist: ['I answered my question'],
    }),
  ],
}

const lab: Template = {
  id: 'lab',
  name: 'Lab report',
  purpose: 'Describe an experiment and what the results mean.',
  style: 'plain',
  builtin: true,
  marginMm: 20,
  parts: defaultParts(),
  fields: [
    f('aim', 'Aim', 'long', 40, 'What are you testing, and why?', {
      checklist: ['My aim names the variable'],
    }),
    f('hypothesis', 'Hypothesis', 'long', 60, 'What do you expect? Say why.', {
      checklist: ['My prediction can be proved wrong'],
    }),
    f('equipment', 'Equipment', 'table', 0, 'List what you used, with sizes.', {
      columns: ['Item', 'Amount'],
      checklist: ['I wrote amounts'],
    }),
    f('method', 'Method', 'long', 200, 'Steps another student could repeat.', {
      checklist: ['Someone else could repeat this'],
    }),
    f('results', 'Results', 'table', 0, 'What happened? Rows and numbers.', {
      columns: ['Trial', 'Light', 'Height cm'],
      checklist: ['Every figure has a caption'],
    }),
    f('analysis', 'Analysis', 'long', 200, 'Explain the numbers. Compare with the hypothesis.', {
      checklist: ['I said if the hypothesis held'],
    }),
    f('errors', 'Errors', 'long', 80, 'What could be wrong? What would you change?', {
      checklist: ['I named one error honestly'],
    }),
    f('conclusion', 'Conclusion', 'long', 100, 'One answer. One next experiment.', {
      checklist: ['I answered the aim'],
    }),
  ],
}

const fieldwork: Template = {
  id: 'fieldwork',
  name: 'Fieldwork report',
  purpose: 'Record observations or data from outside the classroom.',
  style: 'plain',
  builtin: true,
  marginMm: 20,
  parts: defaultParts(),
  fields: [
    f('place', 'Place and time', 'text', 30, 'Where, when and with whom?', {
      checklist: ['I gave date and place'],
    }),
    f('date', 'Date of visit', 'date', 0, 'The day you went.', {
      required: false,
    }),
    f('weather', 'Weather', 'text', 20, 'What was the weather? It can change what you see.', {
      required: false,
    }),
    f('method', 'Method', 'long', 120, 'How did you observe and record?', {
      checklist: ['I said how I recorded notes'],
    }),
    f('observations', 'Observations', 'long', 300, 'What did you see or count? Facts only.', {
      checklist: ['I kept facts apart from ideas'],
    }),
    f('data', 'Data', 'table', 0, 'Counts or measurements from the trip.', {
      columns: ['What', 'Count', 'Note'],
      checklist: ['Every photo has a caption'],
    }),
    f('interpretation', 'Interpretation', 'long', 200, 'What do the findings mean?', {
      checklist: ['I used two sources'],
    }),
    f('limits', 'Limits', 'long', 80, 'What could mislead a reader?', {
      checklist: ['I named one limit'],
    }),
    f('conclusion', 'Conclusion', 'long', 100, 'Answer the question. What next?', {
      checklist: ['I answered my question'],
    }),
  ],
}

const book: Template = {
  id: 'book',
  name: 'Book report',
  purpose: 'Summarise and discuss a book.',
  style: 'school',
  builtin: true,
  marginMm: 20,
  parts: defaultParts(),
  fields: [
    f('author', 'Author', 'text', 0, 'Who wrote the book?'),
    f('booktitle', 'Title', 'text', 0, 'The full title.'),
    f('year', 'Year', 'number', 0, 'When was it published?', { required: false }),
    f('pages', 'Pages', 'number', 0, 'How many pages?', { required: false }),
    f('kind', 'Kind of book', 'text', 0, 'Novel, memoir, history and so on.', {
      required: false,
    }),
    f('summary', 'Summary', 'long', 250, 'What happens?', {
      checklist: ['I kept it short'],
    }),
    f('themes', 'Themes', 'long', 250, 'What ideas does the book carry?', {
      checklist: ['I used two quotes with pages'],
    }),
    f('style', 'Style', 'long', 150, 'How does the author write?', {
      checklist: ['I gave one example'],
    }),
    f('view', 'My view', 'long', 150, 'Did it work for you? Who should read it?', {
      checklist: ['I gave a reason'],
    }),
  ],
}

const caseStudy: Template = {
  id: 'case',
  name: 'Case study',
  purpose: 'Examine one person, group, event or situation.',
  style: 'school',
  builtin: true,
  marginMm: 20,
  parts: defaultParts(),
  fields: [
    f('context', 'Case and context', 'long', 150, 'Who or what is the case? Why this one?', {
      checklist: ['I said why I chose this case'],
    }),
    f('facts', 'Facts', 'long', 200, 'What happened? Dates and numbers.', {
      checklist: ['I separated facts from opinion'],
    }),
    f('evidence', 'Evidence', 'long', 250, 'What do sources say? Where do they disagree?', {
      checklist: ['I used two sources'],
    }),
    f('analysis', 'Analysis', 'long', 200, 'What explains what happened?', {
      checklist: ['I named a cause'],
    }),
    f('options', 'Options', 'long', 150, 'What could be done? Good and bad of each.', {
      checklist: ['I gave two options'],
    }),
    f('recommendation', 'Recommendation', 'long', 120, 'Which option, and why?', {
      checklist: ['My advice follows from the evidence'],
    }),
  ],
}

const informational: Template = {
  id: 'informational',
  name: 'Informational report',
  purpose: 'Present facts clearly, with no personal opinion.',
  style: 'plain',
  builtin: true,
  marginMm: 20,
  parts: defaultParts(),
  fields: [
    f('intro', 'Introduction', 'long', 100, 'What is this report about?', {
      checklist: ['I said what the report covers'],
    }),
    f('facts1', 'Facts 1', 'long', 150, 'First part of the subject. Facts and numbers.', {
      checklist: ['Each fact has a [number]'],
    }),
    f('facts2', 'Facts 2', 'long', 150, 'Second part.', {
      checklist: ['Each fact has a [number]'],
    }),
    f('facts3', 'Facts 3', 'long', 150, 'Third part.', {
      checklist: ['Each fact has a [number]'],
    }),
    f('summary', 'Summary', 'long', 100, 'The main points in three sentences.', {
      checklist: ['I added no new facts here'],
    }),
  ],
}

const analytical: Template = {
  id: 'analytical',
  name: 'Analytical report',
  purpose: 'Interpret evidence and give a recommendation.',
  style: 'school',
  builtin: true,
  marginMm: 20,
  parts: defaultParts(),
  fields: [
    f('question', 'Question', 'long', 30, 'What decision or claim do you examine?', {
      checklist: ['My question asks one thing'],
    }),
    f('fore', 'Evidence for', 'long', 200, 'Best evidence on one side.', {
      checklist: ['I used two sources'],
    }),
    f('against', 'Evidence against', 'long', 200, 'Best evidence on the other side.', {
      checklist: ['I gave the other side fairly'],
    }),
    f('interpretation', 'Interpretation', 'long', 200, 'Which evidence is stronger, and why?', {
      checklist: ['I explained my judgement'],
    }),
    f('recommendation', 'Recommendation', 'long', 150, 'What should happen? What is the risk?', {
      checklist: ['My advice follows from the evidence'],
    }),
  ],
}

const blank: Template = {
  id: 'blank',
  name: 'Blank report',
  purpose: 'An empty page for your own work.',
  style: 'plain',
  builtin: true,
  marginMm: 20,
  parts: defaultParts(),
  fields: [
    f('body', 'Body', 'long', 0, 'Write here. Use Cite to add a source number.', {
      required: false,
    }),
  ],
}

/** The evidence each field asks for. Every other field takes none. */
const evidenceByField: Record<string, Record<string, EvidenceKind>> = {
  research: { background: 'number', method: 'number', findings: 'number', discussion: 'quote' },
  lab: { method: 'number', results: 'number', analysis: 'number' },
  fieldwork: {
    method: 'number',
    observations: 'number',
    data: 'number',
    interpretation: 'quote',
  },
  book: { themes: 'quote', style: 'quote' },
  case: { facts: 'number', evidence: 'quote', analysis: 'number' },
  informational: { facts1: 'number', facts2: 'number', facts3: 'number' },
  analytical: { fore: 'number', against: 'number', interpretation: 'quote' },
  blank: { body: 'number' },
}

const withEvidence = (template: Template): Template => ({
  ...template,
  fields: template.fields.map((field) => ({
    ...field,
    evidence: evidenceByField[template.id]?.[field.id] ?? 'none',
  })),
})

export const builtinTemplates: Template[] = [
  research,
  lab,
  fieldwork,
  book,
  caseStudy,
  informational,
  analytical,
  blank,
].map(withEvidence)

export const findBuiltin = (id: string): Template | undefined =>
  builtinTemplates.find((template) => template.id === id)

export const totalTarget = (template: Template): number =>
  template.fields.reduce((sum, field) => sum + (field.words ?? 0), 0)

export const allChecklist = (template: Template): { fieldId: string; text: string }[] =>
  template.fields.flatMap((field) =>
    (field.checklist ?? []).map((text) => ({ fieldId: field.id, text })),
  )

/** Words in an assignment brief that point at a template. */
const briefWords: { id: string; words: string[] }[] = [
  {
    id: 'lab',
    words: ['experiment', 'hypothesis', 'variable', 'lab', 'results', 'equipment'],
  },
  {
    id: 'fieldwork',
    words: ['observe', 'observation', 'field', 'site', 'visit', 'transect', 'weather'],
  },
  { id: 'book', words: ['book', 'novel', 'author', 'chapter', 'theme', 'read'] },
  { id: 'case', words: ['case', 'situation', 'incident', 'patient', 'client', 'study of'] },
  {
    id: 'informational',
    words: ['explain', 'describe', 'facts', 'overview', 'inform', 'report on'],
  },
  {
    id: 'analytical',
    words: ['evaluate', 'compare', 'argue', 'recommend', 'to what extent', 'analyse', 'analyze'],
  },
  { id: 'research', words: ['research', 'survey', 'questionnaire', 'interview', 'investigate'] },
]

/** The best templates for an assignment brief, best first. */
export function suggestTemplates(brief: string): Template[] {
  const text = brief.toLowerCase()
  if (text.trim().length < 12) return []
  const scored = briefWords
    .map((entry) => ({
      template: findBuiltin(entry.id),
      score: entry.words.reduce(
        (sum, word) => sum + (text.includes(word) ? (word.includes(' ') ? 2 : 1) : 0),
        0,
      ),
    }))
    .filter((entry): entry is { template: Template; score: number } =>
      Boolean(entry.template && entry.score > 0),
    )
    .sort((a, b) => b.score - a.score)
  return scored.slice(0, 2).map((entry) => entry.template)
}

/** A section the brief asks for, when the template has no such field. */
export function briefAsks(brief: string, template: Template): string[] {
  const text = brief.toLowerCase()
  const wanted = ['introduction', 'method', 'results', 'discussion', 'conclusion', 'recommendation']
  const labels = template.fields.map((field) => field.label.toLowerCase())
  return wanted.filter((word) => text.includes(word) && !labels.some((label) => label.includes(word)))
}

/** Make a safe id for a field. */
export function fieldId(label: string, taken: string[]): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'field'
  let id = base
  let n = 2
  while (taken.includes(id)) id = `${base}-${n++}`
  return id
}
