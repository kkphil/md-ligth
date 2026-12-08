import { toHtml } from 'hast-util-to-html'
import type { Root as HastRoot, RootContent as HastNode } from 'hast'
import type { Root, RootContent } from 'mdast'
import { toHast, type Handler } from 'mdast-util-to-hast'
import { opensHtmlContainer, sanitizeHtml, voidHtmlTags, type HtmlPreview } from './safe-html'

export const htmlInline = 'mdlHtmlInline'
export const htmlBlock = 'mdlHtmlBlock'

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
  position?: Root['position']
}

export type MarkdownHtml = MarkdownNode & {
  original: MarkdownNode[]
  preview: HtmlPreview
}

const blockParents = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition'])
const standaloneImage = /^<[ \t]*img(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/i
const handlers: Record<string, Handler> = {
  highlight: (state, node) => ({
    type: 'element', tagName: 'mark', properties: {}, children: state.all(node),
  }),
  inlineMath: (_state, node) => ({
    type: 'text', value: `$${'value' in node ? node.value : ''}$`,
  }),
}

function removeGeneratedClasses(node: HastNode) {
  if (node.type !== 'element') return
  delete node.properties.className
  node.children.forEach(removeGeneratedClasses)
}

/** Match HTML pairs across Markdown nodes. The HTML parser validates the resulting fragment. */
function htmlPairs(children: MarkdownNode[], inline: boolean) {
  const starts = new Map<string, number[]>()
  const pairs = new Map<number, number>()
  children.forEach((node, index) => {
    if (node.type !== 'html') return
    const source = node.value ?? ''
    const tag = /^\s*<(\/?)([a-z][a-z0-9:-]*)(?=[\s/>])/i.exec(source)
    if (!tag) return
    const name = tag[2].toLowerCase()
    if (voidHtmlTags.has(name)) return
    const open = starts.get(name) ?? []
    if (tag[1]) {
      const start = open.pop()
      if (start !== undefined) pairs.set(start, index)
    } else if (inline || opensHtmlContainer(source, name)) {
      open.push(index)
      starts.set(name, open)
    }
  })
  return pairs
}

export function remarkHtml() {
  return (tree: Root, file: { toString(): string }) => {
    const root: MarkdownNode = tree
    const markdown = file.toString()
    const definitions: RootContent[] = []
    const collect = (node: MarkdownNode) => {
      if (node.type === 'definition') definitions.push(node as RootContent)
      node.children?.forEach(collect)
    }
    collect(root)

    const make = (original: MarkdownNode[], inline: boolean): MarkdownHtml => {
      let source = original[0].value ?? ''
      if (original.length > 1) {
        const content = inline
          ? [{ type: 'paragraph', children: original } as RootContent]
          : original as RootContent[]
        const intermediate = toHast(
          { type: 'root', children: [...definitions, ...content] },
          { allowDangerousHtml: true, handlers },
        ) as HastRoot
        const paragraph = intermediate.children.find((child) => child.type === 'element' && child.tagName === 'p')
        const fragment = inline && paragraph?.type === 'element' ? paragraph.children : intermediate.children
        fragment.forEach(removeGeneratedClasses)
        // This is parser input only. It never reaches the DOM or the Quick Look reply.
        source = toHtml(fragment, { allowDangerousHtml: true })
      }
      return { type: inline ? htmlInline : htmlBlock, original, preview: sanitizeHtml(source) }
    }

    const walk = (parent: MarkdownNode) => {
      const { children } = parent
      if (!children) return
      const inline = !blockParents.has(parent.type)
      const pairs = htmlPairs(children, inline)
      const result: MarkdownNode[] = []
      for (let index = 0; index < children.length; index++) {
        const node: MarkdownNode = children[index]
        // A blank line splits a raw img tag into Markdown blocks. Recover the
        // complete tag from its source range before passing it to the HTML parser.
        const start = node.position?.start.offset
        if (!inline && start !== undefined && markdown[start] === '<' && (node.type === 'html' || node.type === 'paragraph')) {
          const image = standaloneImage.exec(markdown.slice(start))?.[0]
          if (image) {
            const end = start + image.length
            let last = index
            while (last + 1 < children.length && (children[last].position?.end.offset ?? end) < end) last++
            const blockEnd = children[last].position?.end.offset ?? 0
            if (blockEnd >= end && !markdown.slice(end, blockEnd).trim()) {
              const normalized = image.replace(/^<[ \t]+/, '<')
              const recovered: MarkdownHtml = {
                type: htmlBlock,
                original: [{ type: 'html', value: image }],
                preview: sanitizeHtml(normalized),
              }
              result.push(recovered)
              index = last
              continue
            }
          }
        }
        if (node.type === 'html') {
          const end = pairs.get(index) ?? index
          result.push(make(children.slice(index, end + 1), inline))
          index = end
        } else {
          walk(node)
          result.push(node)
        }
      }
      parent.children = result
    }
    walk(root)
  }
}
