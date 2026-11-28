export const DEFAULT_LECTURE_TEMPLATE = 'VL_{YY}_{MM}_{DD}'

export interface LectureSettings {
  lectureTemplate: string
  lectureRegex: string
}

const filenameCharacters = /[<>:"/\\|?*\u0000-\u001f]/g
const tokens = /\{(YYYY|YY|MM|DD|course)\}/g
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function lectureNaming(settings: LectureSettings, folder: string, date = new Date()) {
  const two = (n: number) => String(n).padStart(2, '0')
  const values: Record<string, string> = {
    YYYY: String(date.getFullYear()).padStart(4, '0'),
    YY: two(date.getFullYear() % 100),
    MM: two(date.getMonth() + 1),
    DD: two(date.getDate()),
    course: folder.trim().replace(filenameCharacters, '_') || 'Course',
  }
  const template = settings.lectureTemplate.trim()
  if (/{[A-Za-z][A-Za-z0-9]*}/.test(template.replace(tokens, ''))) throw new Error('The template contains an unknown placeholder.')
  let filename = template.replace(tokens, (_, token: string) => values[token])
  if (!filename || filename.startsWith('.') || filename.search(filenameCharacters) >= 0) {
    throw new Error('Enter a visible file name without path separators or reserved characters.')
  }
  if (!/\.(md|markdown|mdown|mkd|txt)$/i.test(filename)) filename += '.md'
  if (new TextEncoder().encode(filename).length > 255) throw new Error('The resulting file name is too long.')

  const expression = settings.lectureRegex.trim()
  if (!expression) return { filename, match: null }
  if (!/\{YY(?:YY)?\}/.test(expression) || !expression.includes('{MM}') || !expression.includes('{DD}')) {
    throw new Error('Use a year, {MM} and {DD} in the regex so it matches today’s note.')
  }
  try {
    const pattern = expression.replace(tokens, (_, token: string) => escapeRegex(values[token]))
    return { filename, match: new RegExp(`^(?:${pattern})$`, 'iu') }
  } catch {
    throw new Error('Enter a valid regular expression.')
  }
}
