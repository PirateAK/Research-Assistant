import { strFromU8, unzipSync } from 'fflate'

/**
 * The PDF reader is large and needs a new browser, so it loads only when a
 * student picks a PDF. The app itself then opens on an older iPad too.
 */
async function pdfReader() {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  return pdfjs
}

const MAX_TEXT = 20_000
const MAX_BYTES = 10 * 1024 * 1024

export type UploadedImage = { name: string; type: string; data: string }

export async function readDocument(file: File): Promise<string> {
  if (file.size > MAX_BYTES) throw new Error('Use a file of 10 MB or less.')
  const name = file.name.toLowerCase()
  if (name.endsWith('.pdf') || file.type === 'application/pdf')
    return (await readPdf(await file.arrayBuffer())).slice(0, MAX_TEXT)
  if (name.endsWith('.docx')) return readDocx(new Uint8Array(await file.arrayBuffer()))
  if (name.endsWith('.txt') || file.type === 'text/plain')
    return (await file.text()).slice(0, MAX_TEXT)
  throw new Error('Use a PDF, DOCX or TXT file.')
}

async function readPdf(buffer: ArrayBuffer): Promise<string> {
  let pdfjs: Awaited<ReturnType<typeof pdfReader>>
  try {
    pdfjs = await pdfReader()
  } catch {
    throw new Error('This device cannot read a PDF here. Use a DOCX or TXT file.')
  }
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer) })
  const pdf = await task.promise
  const pages: string[] = []
  const limit = Math.min(pdf.numPages, 40)
  for (let number = 1; number <= limit; number += 1) {
    const page = await pdf.getPage(number)
    const content = await page.getTextContent()
    pages.push(
      content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' '),
    )
  }
  await pdf.destroy()
  const text = pages.join('\n').trim()
  if (!text) throw new Error('No text found in that PDF. It may be a scan.')
  return text
}

function readDocx(bytes: Uint8Array): string {
  const files = unzipSync(bytes, {
    filter: (file) => file.name === 'word/document.xml',
  })
  const xml = files['word/document.xml']
  if (!xml) throw new Error('That DOCX file has no readable text.')
  const text = strFromU8(xml)
    .replace(/<w:p[ >][^>]*>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!text) throw new Error('That DOCX file has no readable text.')
  return text
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])

export function readImage(file: File): Promise<UploadedImage> {
  if (!IMAGE_TYPES.has(file.type.toLowerCase()))
    return Promise.reject(new Error('Use an image file (PNG, JPEG, WebP, GIF or AVIF).'))
  if (file.size > 6 * 1024 * 1024)
    return Promise.reject(new Error('Use an image of 6 MB or less.'))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      resolve({ name: file.name, type: file.type, data: String(reader.result) })
    reader.onerror = () => reject(new Error('Could not read that image.'))
    reader.readAsDataURL(file)
  })
}
