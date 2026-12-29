import { Editor, editorStateOptionsCtx, editorViewCtx, rootCtx } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import {
  commonmark,
  createCodeBlockCommand,
  remarkHtmlTransformer,
  remarkPreserveEmptyLinePlugin,
  imageSchema,
  insertHrCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleStrongCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from '@milkdown/kit/preset/commonmark'
import {
  gfm,
  tableCellSchema,
  tableHeaderRowSchema,
  tableHeaderSchema,
  tableRowSchema,
  tableSchema,
  toggleStrikethroughCommand,
} from '@milkdown/kit/preset/gfm'
import { history, redoCommand, undoCommand } from '@milkdown/kit/plugin/history'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { indent } from '@milkdown/kit/plugin/indent'
import { trailing, trailingConfig } from '@milkdown/kit/plugin/trailing'
import { cursor } from '@milkdown/kit/plugin/cursor'
import { toggleMark } from '@milkdown/kit/prose/commands'
import { closeHistory } from '@milkdown/kit/prose/history'
import { keymap } from '@milkdown/kit/prose/keymap'
import { Fragment, type Node as PMNode, type Schema, Slice } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey, Selection, TextSelection } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { $prose, $view, callCommand, getMarkdown, replaceAll } from '@milkdown/kit/utils'
import { code, configurePrism } from './extensions/code'
import { htmlPreviews } from './extensions/html'
import { imageDragging } from './extensions/image-drag'
import { configureSerializer, frontMatterValue, markdownExtras } from './extensions/markdown'
import { insertMathBlock, insertMathInline, math } from './extensions/math'
import { foldAll, foldCurrent, folding, revealFoldAt, unfoldAll, unfoldCurrent } from './extensions/fold'
import { linkEditor, slashMenu } from './extensions/popups'
import { listToolbar } from './extensions/list'
import { createTable, pasteIntoTable, tableAt, tableFromClipboard, tables } from './extensions/table'
import { cleanedClipboardProse, readClipboardTable } from './clipboard'
import { IMAGE_EXT } from './images'
import { findRanges, revealMatch, type FindRange } from './find'

const findKey = new PluginKey<DecorationSet>('mdl-find')
const findHighlights = $prose(() => new Plugin({
  key: findKey,
  state: {
    init: () => DecorationSet.empty,
    apply: (tr, previous) => tr.getMeta(findKey) ?? previous.map(tr.mapping, tr.doc),
  },
  props: { decorations: (state) => findKey.getState(state) },
}))

export interface EditorOptions {
  /** Called after every document change. */
  onChange: () => void
  /** Maps a Markdown image `src` to something the webview can load. */
  resolveImage: (src: string) => string
  /** Opens a link the user explicitly followed. */
  openLink: (href: string) => void
  cleanPdfPaste?: () => boolean
  /** A command picked from the `/` menu. */
  onCommand: (id: string) => void
  /** Image files pasted from the clipboard (screenshots, copied images). */
  onImageFiles: (files: File[], pos: number) => void
  /** Pasted content brought along images from the web. */
  onPastedImageUrls: (urls: string[]) => void
}

export type BlockCommand =
  | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'paragraph'
  | 'quote' | 'bullet_list' | 'ordered_list' | 'task_list' | 'code_block' | 'hr' | 'table'
  | 'math_block' | 'callout' | 'toc' | 'mermaid' | 'front_matter'
export type InlineCommand = 'bold' | 'italic' | 'code' | 'strike' | 'highlight' | 'math_inline' | 'link'

export const BLOCK_COMMANDS: readonly string[] = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'paragraph', 'quote', 'bullet_list', 'ordered_list', 'task_list',
  'code_block', 'hr', 'table', 'math_block', 'callout', 'toc', 'mermaid', 'front_matter',
]
export const INLINE_COMMANDS: readonly string[] = ['bold', 'italic', 'code', 'strike', 'highlight', 'math_inline', 'link']

/**
 * Typora shows the `#` markers of the heading the caret is in.
 * We render them as a non-editable hint in the left gutter.
 */
const headingHint = $prose(() => new Plugin({
  key: new PluginKey('mdl-heading-hint'),
  props: {
    decorations(state) {
      const { selection } = state
      if (!(selection instanceof TextSelection)) return null
      const { $from } = selection
      const node = $from.parent
      if (node.type.name !== 'heading') return null
      const level = node.attrs.level as number
      const widget = Decoration.widget($from.start(), () => {
        const span = document.createElement('span')
        span.className = 'md-hint'
        span.contentEditable = 'false'
        span.textContent = '#'.repeat(level)
        return span
      }, { side: -1, key: `h${level}`, ignoreSelection: true })
      return DecorationSet.create(state.doc, [widget])
    },
  },
}))

/** "Start writing…" placeholder for an empty document. */
const placeholder = $prose(() => new Plugin({
  key: new PluginKey('mdl-placeholder'),
  props: {
    decorations(state) {
      const { doc } = state
      const first = doc.firstChild
      const empty = doc.childCount === 1 && first?.type.name === 'paragraph' && first.content.size === 0
      if (!empty) return null
      return DecorationSet.create(doc, [
        Decoration.node(0, first.nodeSize, { class: 'is-empty', 'data-placeholder': 'Start writing… (type / for commands)' }),
      ])
    },
  },
}))

/**
 * Builds a table with a header row and one empty body row. Cells get no
 * alignment so they serialize as plain `| --- |` instead of `| :-- |`.
 */
function buildTable(ctx: Ctx, schema: Schema, headers: string[]) {
  const cell = (type: typeof tableHeaderSchema | typeof tableCellSchema, text = '') =>
    type.type(ctx).create({ alignment: null }, schema.nodes.paragraph.create(null, text ? schema.text(text) : undefined))
  return tableSchema.type(ctx).create(null, [
    tableHeaderRowSchema.type(ctx).create(null, headers.map((h) => cell(tableHeaderSchema, h))),
    tableRowSchema.type(ctx).create(null, headers.map(() => cell(tableCellSchema))),
  ])
}

/**
 * Typora-style table creation: type `| Name | Age |` and press Enter.
 * (Milkdown's own `|3x3| ` shortcut keeps working too.)
 */
const pipeTable = $prose((ctx) => keymap({
  Enter: (state, dispatch) => {
    const { selection } = state
    if (!selection.empty) return false
    const { $from } = selection
    const para = $from.parent
    if (para.type.name !== 'paragraph' || $from.depth !== 1) return false
    const text = para.textContent
    if ($from.parentOffset !== text.length) return false
    const match = /^\s*\|(.+)\|\s*$/.exec(text)
    if (!match) return false
    const cells = match[1].split('|').map((c) => c.trim())
    if (cells.length === 0) return false
    if (!dispatch) return true

    const table = buildTable(ctx, state.schema, cells)
    const start = $from.before()
    const tr = state.tr.replaceWith(start, $from.after(), table)
    // table > row > cell > paragraph: caret into the first body cell
    const firstBodyCell = start + 1 + table.firstChild!.nodeSize + 1 + 1 + 1
    tr.setSelection(TextSelection.create(tr.doc, firstBodyCell))
    dispatch(tr.scrollIntoView())
    return true
  },
}))

const changeNotifier = (onChange: () => void) => $prose(() => new Plugin({
  key: new PluginKey('mdl-change'),
  view: () => ({
    update: (view, prev) => {
      if (!view.state.doc.eq(prev.doc)) onChange()
    },
  }),
}))

/** Clicking the checkbox of a task item (`- [ ] …`) toggles it. */
const taskToggle = $prose(() => new Plugin({
  key: new PluginKey('mdl-task-toggle'),
  props: {
    handleDOMEvents: {
      mousedown: (view, event) => {
        const li = event.target as HTMLElement
        if (li.nodeName !== 'LI' || li.dataset.itemType !== 'task') return false
        const content = li.firstElementChild
        if (!content || event.clientX >= content.getBoundingClientRect().left) return false
        const $pos = view.state.doc.resolve(view.posAtDOM(li, 0))
        for (let d = $pos.depth; d > 0; d--) {
          const node = $pos.node(d)
          if (node.type.name !== 'list_item') continue
          event.preventDefault()
          view.dispatch(view.state.tr.setNodeMarkup($pos.before(d), undefined, { ...node.attrs, checked: !node.attrs.checked }))
          return true
        }
        return false
      },
    },
  },
}))

const imageFiles = (list: FileList | undefined | null) =>
  [...(list ?? [])].filter((f) => f.type.startsWith('image/') || IMAGE_EXT.test(f.name))

function collectImageUrls(slice: Slice) {
  const urls: string[] = []
  slice.content.descendants((node) => {
    if (node.type.name === 'image' && /^https?:\/\//i.test(node.attrs.src)) urls.push(node.attrs.src)
  })
  return urls
}

/** Collapses runs of blank lines (left by empty paragraphs) outside code and math fences. */
function tidyMarkdown(md: string) {
  const out: string[] = []
  let fence: string | null = null
  let blank = 0
  for (const line of md.split('\n')) {
    const trimmed = line.trim()
    if (fence) {
      out.push(line)
      if (trimmed.startsWith(fence) && trimmed.replace(/[`~$]/g, '') === '') fence = null
      continue
    }
    const open = /^(`{3,}|~{3,})/.exec(trimmed)?.[1] ?? (trimmed === '$$' ? '$$' : null)
    if (open) fence = open
    if (trimmed === '') {
      if (++blank > 1) continue
    } else {
      blank = 0
    }
    out.push(line)
  }
  return out.join('\n')
}

function needsTrailingParagraph(last: PMNode | null) {
  if (!last || last.type.name === 'heading') return false
  return last.type.name !== 'paragraph' || last.lastChild?.type.name === 'image' || last.textContent.trim() === '[TOC]'
}

function pastePlainText(view: EditorView, text: string) {
  const { state } = view
  const tr = state.tr
  const normalized = text.replace(/\r\n?/g, '\n')
  const parent = state.selection.$from.parent
  if (parent.type.spec.code || parent.isInline || !normalized.includes('\n')) {
    tr.insertText(normalized)
  } else {
    const { schema } = state
    const chunks = tableAt(state) ? [normalized] : normalized.split('\n\n')
    const paragraphs = chunks.map((chunk) => {
      const nodes: PMNode[] = []
      chunk.split('\n').forEach((line, i) => {
        if (i) nodes.push(schema.nodes.hardbreak.create())
        if (line) nodes.push(schema.text(line))
      })
      return schema.nodes.paragraph.create(null, nodes)
    })
    tr.replaceSelection(new Slice(Fragment.fromArray(paragraphs), 1, 1))
  }
  view.dispatch(closeHistory(tr).scrollIntoView())
}

export async function createEditor(root: HTMLElement, opts: EditorOptions) {
  // Resolves relative image paths against the open file's directory.
  const imageView = $view(imageSchema.node, () => (initial) => {
    const dom = document.createElement('img')
    dom.className = 'image-draggable'
    let current: PMNode = initial
    const render = (node: PMNode) => {
      const src = opts.resolveImage(node.attrs.src)
      if (dom.getAttribute('src') !== src) dom.src = src
      dom.alt = node.attrs.alt
      if (node.attrs.title) dom.title = node.attrs.title
      else dom.removeAttribute('title')
    }
    render(initial)
    return {
      dom,
      update: (node) => {
        if (node.type !== current.type) return false
        current = node
        render(node)
        return true
      },
    }
  })

  // A plain click edits a link; ⌘/Ctrl-click follows it.
  const interactions = $prose(() => new Plugin({
    key: new PluginKey('mdl-interactions'),
    props: {
      handleDOMEvents: {
        paste: (view, event) => {
          const parent = view.state.selection.$from.parent
          if (parent.type.spec.code || parent.isInline) return false
          const cells = readClipboardTable(event.clipboardData)
          if (cells) {
            event.preventDefault()
            if (!pasteIntoTable(view, cells)) {
              const tr = view.state.tr.replaceSelectionWith(tableFromClipboard(view.state.schema, cells), false)
              view.dispatch(closeHistory(tr).scrollIntoView())
            }
            return true
          }
          const cleaned = opts.cleanPdfPaste?.() === false ? null : cleanedClipboardProse(event.clipboardData)
          if (cleaned === null) return false
          event.preventDefault()
          pastePlainText(view, cleaned)
          return true
        },
        click: (view, event) => {
          const anchor = (event.target as Element | null)?.closest?.('a')
          if (!anchor || event.button !== 0) return false
          const pos = view.posAtDOM(anchor, 0)
          const mark = view.state.doc.resolve(pos).nodeAfter?.marks.find((mark) => mark.type === view.state.schema.marks.link)
          if (!mark) return false
          // Milkdown strips file: and drive-letter paths from DOM hrefs.
          event.preventDefault()
          if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) opts.openLink(mark.attrs.href)
          return true
        },
      },
      handlePaste(view, event) {
        const data = event.clipboardData
        const files = imageFiles(data?.files)
        // Screenshots and copied image files; pasted web content keeps its own handling.
        if (!files.length || data?.getData('text/html') || data?.getData('text/plain')) return false
        event.preventDefault()
        opts.onImageFiles(files, view.state.selection.from)
        return true
      },
      transformPasted(slice) {
        const urls = collectImageUrls(slice)
        if (urls.length) setTimeout(() => opts.onPastedImageUrls(urls))
        return slice
      },
    },
  }))

  const links = linkEditor(opts.openLink)

  const editor = await Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root)
      ctx.update(trailingConfig.key, (config) => ({ ...config, shouldAppend: needsTrailingParagraph }))
      ctx.update(editorStateOptionsCtx, (override) => (options) => {
        const state = override(options)
        const { doc } = state
        // Loading a file creates a fresh state, so the trailing plugin has no transaction to append to yet.
        if (!doc || !needsTrailingParagraph(doc.lastChild)) return state
        const paragraph = doc.type.schema.nodes.paragraph.create()
        return { ...state, doc: doc.copy(doc.content.append(Fragment.from(paragraph))) }
      })
      configureSerializer(ctx)
      configurePrism(ctx)
    })
    // Keep empty lines as spacing and let the HTML extension handle native
    // Markdown blocks before Milkdown can wrap them in inline paragraphs.
    .use(commonmark.filter((plugin) => ![...remarkPreserveEmptyLinePlugin, ...remarkHtmlTransformer].includes(plugin)))
    .use(gfm)
    // Before `indent`, so Tab in the last table cell can add a row.
    .use(tables)
    .use(listToolbar)
    .use(math)
    .use(markdownExtras)
    .use(htmlPreviews(opts.openLink, opts.resolveImage))
    .use(code)
    .use(history)
    .use(clipboard)
    .use(indent)
    .use(trailing)
    .use(cursor)
    .use(changeNotifier(opts.onChange))
    .use(pipeTable)
    .use(taskToggle)
    .use(headingHint)
    .use(folding)
    .use(placeholder)
    .use(findHighlights)
    .use(imageView)
    .use(imageDragging)
    .use(interactions)
    .use(links.plugin)
    .use(slashMenu(opts.onCommand))
    .create()

  const view = (): EditorView => editor.action((ctx: Ctx) => ctx.get(editorViewCtx))
  /** The saved document, or null if this editor doesn't hold it. */
  let cleanDoc: PMNode | null = view().state.doc

  const call = <T>(key: Parameters<typeof callCommand>[0], payload?: T) =>
    editor.action(callCommand(key as never, payload as never))

  /** Replaces the caret's empty block with `node`, or inserts it after the current block. */
  const insertBlock = (node: PMNode, caretOffset = 1) => {
    const v = view()
    const { state } = v
    const { $from } = state.selection
    const depth = Math.max(1, $from.depth)
    // Table cells only hold text: putting a block there would tear the table apart.
    const emptyBlock = !tableAt(state) && $from.parent.isTextblock && $from.parent.content.size === 0
    const at = emptyBlock ? $from.before(depth) : $from.after(1)
    const tr = emptyBlock ? state.tr.replaceWith(at, $from.after(depth), node) : state.tr.insert(at, node)
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(at + caretOffset, tr.doc.content.size))))
    v.dispatch(tr.scrollIntoView())
  }

  /** Inserts a `cols` × `rows` table (rows include the header) with the caret in its first cell. */
  const insertTable = (cols = 3, rows = 3) => insertBlock(createTable(view().state.schema, cols, rows), 4)

  return {
    getMarkdown: (): string => tidyMarkdown(editor.action(getMarkdown())),

    /** Replaces the whole document. `fresh` also resets undo history. */
    setMarkdown(markdown: string, fresh = true) {
      editor.action(replaceAll(markdown, fresh))
      if (fresh) cleanDoc = view().state.doc
    },

    isDirty: () => !cleanDoc || !view().state.doc.eq(cleanDoc),
    markClean() { cleanDoc = view().state.doc },
    /** The file on disk differs from every state of this document, so undo can't make it clean. */
    markDirty() { cleanDoc = null },

    find(query: string): FindRange[] {
      if (!query) return []
      const results: FindRange[] = []
      view().state.doc.descendants((block, pos) => {
        if (!block.isTextblock) return true
        let text = ''
        let start = pos + 1
        const collect = () => {
          for (const r of findRanges(text, query)) results.push({ from: start + r.from, to: start + r.to })
          text = ''
        }
        block.forEach((node, offset) => {
          if (node.isText) text += node.text
          else { collect(); start = pos + 1 + offset + node.nodeSize }
        })
        collect()
        return false
      })
      return results
    },

    /** Marks the matches and, given a `scroller`, brings the active one into view. */
    highlightFind(ranges: FindRange[], active: number, scroller: HTMLElement | null) {
      const v = view()
      const decorations = ranges.map((r, i) => Decoration.inline(r.from, r.to, { class: i === active ? 'find-hit active' : 'find-hit' }))
      v.dispatch(v.state.tr.setMeta(findKey, DecorationSet.create(v.state.doc, decorations)))
      if (active < 0 || !scroller) return
      revealFoldAt(v, ranges[active].from)
      const from = v.coordsAtPos(ranges[active].from)
      const to = v.coordsAtPos(ranges[active].to, -1)
      revealMatch(scroller, from.top, to.bottom)
    },

    selectFind(range: FindRange) {
      const v = view()
      revealFoldAt(v, range.from)
      v.focus()
      v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, range.from, range.to)).scrollIntoView())
    },

    replaceFind(ranges: FindRange[], text: string) {
      const v = view()
      const tr = v.state.tr
      for (const { from, to } of [...ranges].reverse()) tr.insertText(text, from, to)
      v.dispatch(tr)
    },
    isEmpty() {
      const doc = view().state.doc
      return doc.childCount <= 1 && doc.textContent.length === 0
    },
    text: () => view().state.doc.textBetween(0, view().state.doc.content.size, '\n', ' '),
    frontMatter: (key: string) => frontMatterValue(view().state.doc, key),
    setSpellcheck(on: boolean) { view().dom.spellcheck = on },

    insertTable(cols: number, rows: number) {
      insertTable(cols, rows)
      view().focus()
    },

    focus() { view().focus() },
    pastePlainText(text: string) { pastePlainText(view(), text) },
    /** Focuses the final writing position on a click below the document content. */
    focusEndIfBelow(event: MouseEvent) {
      const v = view()
      const { doc } = v.state
      const last = doc.lastChild!
      let end = doc.content.size
      // Include the gap above the trailing typing area in the clickable space.
      if (doc.childCount > 1 && last.type.name === 'paragraph' && last.content.size === 0) end -= last.nodeSize
      let dom: Element | undefined
      while (end > 0) {
        const block = doc.resolve(end).nodeBefore!
        end -= block.nodeSize
        const candidate = v.nodeDOM(end)
        if (candidate instanceof Element && candidate.getClientRects().length) { dom = candidate; break }
      }
      if (!dom || event.clientY < dom.getBoundingClientRect().bottom) return
      if (event.target instanceof Node && dom.contains(event.target)) return

      event.preventDefault()
      v.focus()
      v.dispatch(v.state.tr.setSelection(Selection.atEnd(doc)).scrollIntoView())
    },
    undo() { call(undoCommand.key) },
    redo() { call(redoCommand.key) },

    inline(cmd: InlineCommand) {
      const v = view()
      switch (cmd) {
        case 'bold': call(toggleStrongCommand.key); break
        case 'italic': call(toggleEmphasisCommand.key); break
        case 'code': call(toggleInlineCodeCommand.key); break
        case 'strike': call(toggleStrikethroughCommand.key); break
        case 'highlight': toggleMark(v.state.schema.marks.highlight)(v.state, v.dispatch); break
        case 'math_inline': insertMathInline(v); break
        case 'link': links.api.open(v); return
      }
      v.focus()
    },

    block(cmd: BlockCommand) {
      const v = view()
      const { schema } = v.state
      const heading = /^h([1-6])$/.exec(cmd)
      if (heading) {
        // Pressing the shortcut for the current level toggles back to text, like Typora.
        const { $from } = v.state.selection
        const level = Number(heading[1])
        if ($from.parent.type.name === 'heading' && $from.parent.attrs.level === level) call(turnIntoTextCommand.key)
        else call(wrapInHeadingCommand.key, level)
      } else {
        switch (cmd) {
          case 'paragraph': call(turnIntoTextCommand.key); break
          case 'quote': call(wrapInBlockquoteCommand.key); break
          case 'bullet_list': call(wrapInBulletListCommand.key); break
          case 'ordered_list': call(wrapInOrderedListCommand.key); break
          case 'task_list': {
            call(wrapInBulletListCommand.key)
            const { state } = view()
            const { $from } = state.selection
            for (let d = $from.depth; d > 0; d--) {
              const node = $from.node(d)
              if (node.type.name !== 'list_item') continue
              view().dispatch(state.tr.setNodeMarkup($from.before(d), undefined, { ...node.attrs, checked: false }))
              break
            }
            break
          }
          case 'code_block': call(createCodeBlockCommand.key); break
          case 'hr':
            if (tableAt(v.state)) insertBlock(schema.nodes.hr.create())
            else call(insertHrCommand.key)
            break
          case 'table': insertTable(); break
          case 'math_block': insertMathBlock(v); break
          case 'callout': {
            // blockquote > [!NOTE] paragraph, then an empty paragraph for the content
            const p = schema.nodes.paragraph
            const marker = p.create(null, schema.text('[!NOTE]'))
            insertBlock(schema.nodes.blockquote.create(null, [marker, p.create()]), 1 + marker.nodeSize + 1)
            break
          }
          case 'toc': {
            const p = schema.nodes.paragraph
            insertBlock(p.create(null, schema.text('[TOC]')), 0)
            const { state } = view()
            const after = state.selection.$from.after(1)
            const tr = state.tr.insert(after, p.create())
            view().dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)))
            break
          }
          case 'mermaid': {
            const sample = 'graph TD\n  A[Start] --> B{Idea?}\n  B -->|yes| C[Write it down]\n  B -->|no| D[Coffee]'
            insertBlock(schema.nodes.code_block.create({ language: 'mermaid' }, schema.text(sample)), 1 + sample.length)
            break
          }
          case 'front_matter': {
            const { state } = v
            const first = state.doc.firstChild
            if (first?.type.name === 'front_matter') {
              v.dispatch(state.tr.setSelection(TextSelection.create(state.doc, 1 + first.content.size)))
            } else {
              const tr = state.tr.insert(0, schema.nodes.front_matter.create(null, schema.text('title: ')))
              v.dispatch(tr.setSelection(TextSelection.create(tr.doc, 8)).scrollIntoView())
            }
            break
          }
        }
      }
      view().focus()
    },

    /**
     * Inserts an image on its own line at `pos` (or the caret) and puts the
     * caret on the line below it, so typing continues under the picture.
     */
    insertImage(src: string, alt = '', pos?: number) {
      const v = view()
      const { state } = v
      const { schema } = state
      const image = schema.nodes.image.create({ src, alt, title: '' })
      const $at = state.doc.resolve(Math.min(pos ?? state.selection.from, state.doc.content.size))
      const block = $at.parent
      const cell = $at.depth > 1 && /^table_(cell|header)$/.test($at.node(-1).type.name)

      // Table cells hold a single line: the image goes inline there.
      if (cell) {
        const tr = state.tr.insert($at.pos, image)
        v.dispatch(tr.setSelection(TextSelection.create(tr.doc, $at.pos + image.nodeSize)).scrollIntoView())
        v.focus()
        return
      }

      const line = schema.nodes.paragraph.create(null, image)
      let tr = state.tr
      let below: number // position right after the image's line
      if (!block.isTextblock || $at.depth === 0) {
        tr = tr.insert($at.pos, line)
        below = $at.pos + line.nodeSize
      } else if (block.type.name === 'paragraph' && block.content.size === 0) {
        tr = tr.replaceWith($at.before(), $at.after(), line) // an empty line becomes the image
        below = $at.before() + line.nodeSize
      } else if ($at.parentOffset === 0 && !block.type.spec.code) {
        // Caret at the start of a line: the image goes above it, the caret stays on that line.
        tr = tr.insert($at.before(), line)
        const start = $at.before() + line.nodeSize + 1
        v.dispatch(tr.setSelection(TextSelection.create(tr.doc, start)).scrollIntoView())
        v.focus()
        return
      } else {
        tr = tr.insert($at.after(), line)
        below = $at.after() + line.nodeSize
      }

      const next = tr.doc.resolve(below).nodeAfter
      if (!(next?.type.name === 'paragraph' && next.content.size === 0)) tr.insert(below, schema.nodes.paragraph.create())
      v.dispatch(tr.setSelection(TextSelection.create(tr.doc, below + 1)).scrollIntoView())
      v.focus()
    },

    /** After an online image was downloaded, point every copy of it at the local file. */
    replaceImageSrc(from: string, to: string) {
      const v = view()
      const tr = v.state.tr
      v.state.doc.descendants((node, pos) => {
        if (node.type.name === 'image' && node.attrs.src === from) tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: to })
      })
      if (tr.docChanged) v.dispatch(tr)
    },

    headings() {
      const out: { level: number; text: string; pos: number }[] = []
      view().state.doc.descendants((node, pos) => {
        if (node.type.name === 'heading') out.push({ level: node.attrs.level, text: node.textContent, pos })
        return node.isBlock && node.type.name !== 'heading'
      })
      return out
    },

    /** Scrolls the block at `pos` to the top and puts the caret at its end. */
    goTo(pos: number) {
      const v = view()
      const node = v.state.doc.nodeAt(pos)
      if (!node) return
      v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, pos + node.nodeSize - 1)))
      ;(v.nodeDOM(pos) as HTMLElement | null)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      v.focus()
    },

    stats() {
      const doc = view().state.doc
      const text = doc.textBetween(0, doc.content.size, '\n', ' ')
      let paragraphs = 0
      doc.descendants((node) => {
        if (node.isTextblock && node.textContent.trim()) paragraphs++
        return !node.isTextblock
      })
      return { text, paragraphs }
    },

    /** Section folding (view only, not saved). */
    fold(action: 'fold' | 'unfold' | 'fold_all' | 'unfold_all') {
      const v = view()
      if (action === 'fold') foldCurrent(v)
      else if (action === 'unfold') unfoldCurrent(v)
      else if (action === 'fold_all') foldAll(v)
      else unfoldAll(v)
      v.focus()
    },

    posAtCoords(left: number, top: number) {
      return view().posAtCoords({ left, top })?.pos ?? null
    },

    destroy: () => editor.destroy(),
  }
}

export type MdEditor = Awaited<ReturnType<typeof createEditor>>
