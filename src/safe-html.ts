import { defaultTreeAdapter, html, parseFragment, type DefaultTreeAdapterTypes } from 'parse5'

export type HtmlText = { type: 'text'; value: string }
export type HtmlElement = {
  type: 'element'
  tagName: string
  properties: Record<string, string | boolean>
  children: HtmlNode[]
}
export type HtmlNode = HtmlText | HtmlElement
export type HtmlPreview = { children: HtmlNode[]; warning: string }

export const htmlWarningClass = 'html-preview-warning'

const words = (value: string) => new Set(value.trim().split(/\s+/))

// HTML Living Standard, element index. New and obsolete elements default to
// blocked. Only these HTML-namespace elements can reach either preview.
const allowed = words(`
  a abbr address article aside b bdi bdo blockquote br caption cite code col
  colgroup data dd del details dfn div dl dt em figcaption figure footer h1 h2
  h3 h4 h5 h6 header hgroup hr i img ins kbd label li main mark menu meter nav ol
  optgroup option p pre progress q rp rt ruby s samp search section select
  small span strong sub summary sup table tbody td tfoot th thead time tr
  u ul var wbr
`)

// Drop the content of active, hidden and embedded elements as well. Other
// blocked elements are unwrapped so their document text can still be read.
const dropContents = words(`
  audio canvas datalist embed frame frameset iframe noembed noframes noscript
  object plaintext script selectedcontent slot style template textarea title
  video xmp
`)

export const voidHtmlTags = words(`
  area base br col embed hr img input keygen link meta param source track wbr
`)

// Native controls and table elements are useful only in their intended context.
const permittedParents: Record<string, readonly string[]> = {
  caption: ['table'],
  col: ['colgroup'],
  colgroup: ['table'],
  li: ['menu', 'ol', 'ul'],
  optgroup: ['select'],
  option: ['select', 'optgroup'],
  summary: ['details'],
  tbody: ['table'],
  td: ['tr'],
  tfoot: ['table'],
  th: ['tr'],
  thead: ['table'],
  tr: ['table', 'tbody', 'tfoot', 'thead'],
}

type AttributeRule = (value: string) => boolean
const text: AttributeRule = () => true
const boolean: AttributeRule = () => true
const boundedInteger: AttributeRule = (value) => /^-?[0-9]{1,6}$/.test(value)
const span: AttributeRule = (value) => /^[1-9][0-9]?$/.test(value)
const dimension: AttributeRule = (value) => /^(?:0|[1-9][0-9]{0,3})(?:px)?$/i.test(value) && parseInt(value, 10) <= 4096
const number: AttributeRule = (value) => /^-?[0-9]{1,8}(?:\.[0-9]{1,8})?$/.test(value)

// Require an explicit HTTPS URL, without browser-relative URLs, credentials,
// control characters or backslashes. Editor links open via the app's opener.
const httpsLink: AttributeRule = (value) => {
  if (/[\s\\\x00-\x1f\x7f]/.test(value)) return false
  const url = /^https:\/\/[a-z\d][a-z\d.-]*(?::([0-9]{1,5}))?(?:[/?#].*)?$/i.exec(value)
  return !!url && (!url[1] || Number(url[1]) <= 65535)
}

// Only document-relative raster paths and embedded raster images can reach an img.
const relativeImage: AttributeRule = (value) => {
  try {
    const path = decodeURIComponent(value)
    return path.trim() === path && !/^[\/]|[\\:?#\x00-\x1f\x7f]/.test(path) && !path.split('/').includes('..')
      && /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?)$/i.test(path)
  } catch {
    return false
  }
}

const imageStyle: AttributeRule = (value) => {
  const declarations = value.trim().replace(/;$/, '').split(';')
  return declarations.every((declaration) => {
    const match = /^\s*(width|height|zoom)\s*:\s*(\d{1,4}(?:\.\d{1,4})?|\.\d{1,4})(px|%)?\s*$/i.exec(declaration)
    if (!match) return false
    const [, property, raw, unit] = match
    const amount = Number(raw)
    if (property.toLowerCase() === 'zoom') {
      return unit === '%' ? amount >= 1 && amount <= 400 : !unit && amount >= 0.01 && amount <= 4
    }
    return unit === '%' ? amount <= 400 : unit ? amount <= 4096 : amount === 0
  })
}

const embeddedImage: AttributeRule = (value) => {
  if (value.length > 4 * 1024 * 1024) return false
  const image = /^data:image\/(png|jpeg|gif|webp|avif);base64,([a-z0-9+/]+={0,2})$/i.exec(value)
  if (!image) return false

  // Decode just the signature. The Quick Look JavaScriptCore context has no atob.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const sample = image[2].slice(0, 16).replace(/=+$/, '')
  const bytes: number[] = []
  for (let offset = 0; offset + 1 < sample.length; offset += 4) {
    const first = alphabet.indexOf(sample[offset])
    const second = alphabet.indexOf(sample[offset + 1])
    bytes.push((first << 2) | (second >> 4))
    if (offset + 2 >= sample.length) break
    const third = alphabet.indexOf(sample[offset + 2])
    bytes.push(((second & 15) << 4) | (third >> 2))
    if (offset + 3 >= sample.length) break
    bytes.push(((third & 3) << 6) | alphabet.indexOf(sample[offset + 3]))
  }
  const signature = String.fromCharCode(...bytes)
  switch (image[1].toLowerCase()) {
    case 'png': return signature.startsWith('\x89PNG\r\n\x1a\n')
    case 'jpeg': return signature.startsWith('\xff\xd8\xff')
    case 'gif': return signature.startsWith('GIF87a') || signature.startsWith('GIF89a')
    case 'webp': return signature.startsWith('RIFF') && signature.slice(8) === 'WEBP'
    case 'avif': return /^ftypavi[fs]$/.test(signature.slice(4))
    default: return false
  }
}

const globalAttributes: Record<string, AttributeRule> = {
  dir: (value) => /^(?:ltr|rtl|auto)$/i.test(value),
  lang: (value) => /^[a-z0-9-]{0,80}$/i.test(value),
  title: text,
}

const tableCell = { colspan: span, rowspan: span }
const tagAttributes: Record<string, Record<string, AttributeRule>> = {
  a: { href: httpsLink },
  col: { span },
  colgroup: { span },
  data: { value: text },
  details: { open: boolean },
  img: { alt: text, src: (value) => relativeImage(value) || embeddedImage(value), height: dimension, width: dimension, style: imageStyle },
  li: { value: boundedInteger },
  meter: { value: number, min: number, max: number, low: number, high: number, optimum: number },
  ol: { start: boundedInteger, reversed: boolean, type: (value) => /^[1aAiI]$/.test(value) },
  optgroup: { disabled: boolean, label: text },
  option: { disabled: boolean, label: text, selected: boolean, value: text },
  progress: { max: number, value: number },
  select: { disabled: boolean, multiple: boolean, size: span },
  td: tableCell,
  th: { ...tableCell, scope: (value) => /^(?:col|colgroup|row|rowgroup)$/i.test(value) },
  time: { datetime: text },
}

function own<T>(record: Record<string, T>, name: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, name) ? record[name] : undefined
}

/** Whether a Markdown HTML block starts a container that may end after a blank line. */
export function opensHtmlContainer(source: string, name: string): boolean {
  if (!allowed.has(name) || voidHtmlTags.has(name)) return false
  const parsed = parseFragment(source, { sourceCodeLocationInfo: true })
  const start = source.search(/\S/)
  return parsed.childNodes.some((node) =>
    defaultTreeAdapter.isElementNode(node) && node.tagName === name
    && node.sourceCodeLocation?.startTag?.startOffset === start && !node.sourceCodeLocation?.endTag,
  )
}

export function sanitizeHtml(source: string): HtmlPreview {
  const issues = new Set<string>()
  const parsed = parseFragment(source, {
    sourceCodeLocationInfo: true,
    onParseError: ({ code }) => {
      issues.add(code === 'duplicate-attribute' ? 'duplicate attribute' : 'invalid markup')
    },
  })
  const ranges: Array<{ startOffset: number; endOffset: number }> = []
  const remember = (range: { startOffset: number; endOffset: number } | null | undefined) => {
    if (range) ranges.push(range)
  }

  const clean = (
    nodes: DefaultTreeAdapterTypes.ChildNode[],
    parent = '',
    depth = 0,
    insideLink = false,
  ): HtmlNode[] => {
    if (depth > 100) {
      issues.add('nested content')
      return []
    }
    return nodes.flatMap((node): HtmlNode[] => {
      if (!defaultTreeAdapter.isElementNode(node)) {
        remember(node.sourceCodeLocation)
        return defaultTreeAdapter.isTextNode(node) ? [{ type: 'text', value: node.value }] : []
      }

      const { tagName, sourceCodeLocation: location } = node
      if (node.namespaceURI !== html.NS.HTML || dropContents.has(tagName)) {
        remember(location)
        issues.add(`<${tagName}>`)
        return []
      }

      remember(location?.startTag)
      remember(location?.endTag)
      const parents = own(permittedParents, tagName)
      if (!allowed.has(tagName) || (parents && !parents.includes(parent)) || (tagName === 'a' && insideLink)) {
        issues.add(`<${tagName}>`)
        return clean(node.childNodes, parent, depth + 1, insideLink)
      }

      const properties: HtmlElement['properties'] = {}
      const rules = own(tagAttributes, tagName)
      for (const { name, value, namespace } of node.attrs) {
        const rule = (rules ? own(rules, name) : undefined) ?? own(globalAttributes, name)
        if (namespace || !rule?.(value)) {
          issues.add(`<${tagName} ${name.slice(0, 40)}>`)
        } else if (rule === dimension) {
          properties[name] = value.replace(/px$/i, '')
        } else {
          properties[name] = rule === boolean ? true : value
        }
      }

      if (tagName === 'img' && !properties.src) {
        return typeof properties.alt === 'string' ? [{ type: 'text', value: properties.alt }] : []
      }
      const children = clean(node.childNodes, tagName, depth + 1, insideLink || tagName === 'a')
      // Keep options text-only, including in browsers with customizable selects.
      if (tagName === 'option' && children.some((child) => child.type !== 'text')) {
        issues.add('<option> content')
        return [{ type: 'element', tagName, properties, children: [{ type: 'text', value: htmlText(children) }] }]
      }
      return [{ type: 'element', tagName, properties, children }]
    })
  }

  const children = clean(parsed.childNodes)

  // The parser can silently discard some markup, such as document wrappers.
  // Also report any source that wasn't represented in the parsed fragment.
  let end = 0
  for (const range of ranges.sort((a, b) => a.startOffset - b.startOffset)) {
    if (end < range.startOffset && source.slice(end, range.startOffset).trim()) issues.add('unsupported markup')
    end = Math.max(end, range.endOffset)
  }
  if (source.slice(end).trim()) issues.add('unsupported markup')

  const shown = [...issues].slice(0, 4)
  const more = issues.size - shown.length
  const warning = shown.length ? `HTML ignored: ${shown.join(', ')}${more ? ` (+${more} more)` : ''}` : ''
  return { children, warning }
}

export function htmlText(nodes: HtmlNode[]): string {
  return nodes.map((node) => node.type === 'text' ? node.value : htmlText(node.children)).join('')
}
