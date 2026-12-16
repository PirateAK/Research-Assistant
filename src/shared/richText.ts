export type RichBlockKind = 'heading' | 'bullet' | 'number'

/** Keep typed angle brackets as text, not as active formatting tags. */
export function encodeRichText(text: string): string {
  return text.replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function decodeRichText(text: string): string {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}
