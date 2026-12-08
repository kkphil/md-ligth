import type { Node as PMNode } from '@milkdown/kit/prose/model'
import { $nodeSchema, $remark, $view } from '@milkdown/kit/utils'
import { htmlBlock, htmlInline, remarkHtml, type MarkdownHtml } from '../remark-html'
import { htmlText, htmlWarningClass, type HtmlNode, type HtmlPreview } from '../safe-html'

const remarkHtmlPlugin = $remark('remarkHtml', () => remarkHtml)

function htmlSchema(inline: boolean) {
  const name = inline ? htmlInline : htmlBlock
  return $nodeSchema(name, () => ({
    group: inline ? 'inline' : 'block',
    inline,
    atom: true,
    attrs: {
      original: { validate: 'object' },
      preview: { validate: 'object' },
    },
    leafText: (node) => htmlText((node.attrs.preview as HtmlPreview).children),
    toDOM: (node) => [inline ? 'span' : 'div', htmlText((node.attrs.preview as HtmlPreview).children)],
    parseMarkdown: {
      match: (node) => node.type === name,
      runner: (state, node, type) => {
        const { original, preview } = node as unknown as MarkdownHtml
        state.addNode(type, { original, preview })
      },
    },
    toMarkdown: {
      match: (node) => node.type.name === name,
      runner: (state, node) => {
        // The serializer can modify child nodes, so pass it a fresh copy.
        const original = JSON.parse(JSON.stringify(node.attrs.original)) as Parameters<typeof state.addNode>[1]
        for (const { type, children, value, ...properties } of original ?? []) {
          state.addNode(type, children, typeof value === 'string' ? value : undefined,
            properties as Parameters<typeof state.addNode>[3])
        }
      },
    },
  }))
}

const inlineHtmlSchema = htmlSchema(true)
const blockHtmlSchema = htmlSchema(false)

function buildNode(node: HtmlNode, openLink: (href: string) => void, resolveImage: (src: string) => string): Node {
  if (node.type === 'text') return document.createTextNode(node.value)

  const element = document.createElement(node.tagName)
  for (const [name, value] of Object.entries(node.properties)) {
    if (node.tagName === 'a' && name === 'href' && typeof value === 'string') {
      // Route explicit activation to the system browser and keep the editor in place.
      element.classList.add('html-preview-link')
      element.setAttribute('role', 'link')
      element.tabIndex = 0
      element.addEventListener('click', () => openLink(value))
      element.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        openLink(value)
      })
    } else if (node.tagName === 'img' && name === 'src' && typeof value === 'string') {
      element.setAttribute('src', /^data:/i.test(value) ? value : resolveImage(value))
    } else {
      element.setAttribute(name, value === true ? '' : String(value))
    }
  }
  for (const child of node.children) element.append(buildNode(child, openLink, resolveImage))
  return element
}

export function htmlPreviews(openLink: (href: string) => void, resolveImage: (src: string) => string) {
  const view = (schema: ReturnType<typeof htmlSchema>, inline: boolean) =>
    $view(schema.node, () => (node: PMNode) => {
      const dom = document.createElement(inline ? 'span' : 'div')
      dom.className = inline ? 'html-preview html-preview-inline' : 'html-preview html-preview-block'
      dom.contentEditable = 'false'
      const preview = node.attrs.preview as HtmlPreview
      if (preview.children.length === 1 && preview.children[0].type === 'element' && preview.children[0].tagName === 'img') {
        dom.classList.add('image-draggable')
      }
      dom.hidden = !preview.children.length && !preview.warning
      for (const child of preview.children) dom.append(buildNode(child, openLink, resolveImage))
      if (preview.warning) {
        const warning = document.createElement(inline ? 'span' : 'div')
        warning.className = htmlWarningClass
        warning.textContent = preview.warning
        dom.append(warning)
      }

      return {
        dom,
        stopEvent: (event: Event) => event.target instanceof Element
          && !!event.target.closest('a, select, summary'),
        ignoreMutation: () => true,
      }
    })

  return [
    ...remarkHtmlPlugin,
    ...inlineHtmlSchema,
    ...blockHtmlSchema,
    view(inlineHtmlSchema, true),
    view(blockHtmlSchema, false),
  ]
}
