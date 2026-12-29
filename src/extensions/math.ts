/**
 * LaTeX math, Typora style: `$E=mc^2$` inline and `$$ … $$` blocks.
 * Rendered with KaTeX; the LaTeX source appears while the caret is inside.
 */
import katex from 'katex'
import 'katex/dist/katex.min.css'
import remarkMath from 'remark-math'
import { InputRule, undoInputRule } from '@milkdown/kit/prose/inputrules'
import { keymap } from '@milkdown/kit/prose/keymap'
import type { Node as PMNode } from '@milkdown/kit/prose/model'
import { type EditorState, Plugin, PluginKey, TextSelection, type Transaction } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { $inputRule, $nodeSchema, $prose, $remark, $view } from '@milkdown/kit/utils'
import { inInlineCode } from './markdown'
import { tableAt } from './table'

export const remarkMathPlugin = $remark('remarkMath', () => remarkMath)

export const mathInlineSchema = $nodeSchema('math_inline', () => ({
  group: 'inline',
  inline: true,
  content: 'text*',
  marks: '',
  parseDOM: [{ tag: 'span[data-type="math-inline"]' }],
  toDOM: () => ['span', { 'data-type': 'math-inline' }, 0],
  parseMarkdown: {
    match: (node) => node.type === 'inlineMath',
    runner: (state, node, type) => {
      state.openNode(type)
      if (node.value) state.addText(node.value as string)
      state.closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'math_inline',
    runner: (state, node) => {
      state.addNode('inlineMath', undefined, node.textContent)
    },
  },
}))

export const mathBlockSchema = $nodeSchema('math_block', () => ({
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  parseDOM: [{ tag: 'div[data-type="math-block"]', preserveWhitespace: 'full' }],
  toDOM: () => ['div', { 'data-type': 'math-block' }, 0],
  parseMarkdown: {
    match: (node) => node.type === 'math',
    runner: (state, node, type) => {
      state.openNode(type)
      if (node.value) state.addText(node.value as string)
      state.closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'math_block',
    runner: (state, node) => {
      state.addNode('math', undefined, node.textContent)
    },
  },
}))

export function renderMath(target: HTMLElement, tex: string, displayMode: boolean) {
  if (!tex.trim()) {
    target.textContent = displayMode ? 'Empty formula' : '…'
    target.classList.add('math-empty')
    return
  }
  target.classList.remove('math-empty')
  katex.render(tex, target, { throwOnError: false, displayMode, output: 'htmlAndMathml' })
}

function mathView(displayMode: boolean) {
  return (initial: PMNode) => {
    const dom = document.createElement(displayMode ? 'div' : 'span')
    dom.className = displayMode ? 'math-block' : 'math-inline'
    const source = document.createElement(displayMode ? 'pre' : 'span')
    source.className = 'math-src'
    source.spellcheck = false
    const preview = document.createElement(displayMode ? 'div' : 'span')
    preview.className = 'math-render'
    preview.contentEditable = 'false'
    if (displayMode) {
      // The label sits outside the editable source: decorations *inside* it
      // (like CSS ::before) confuse WebKit's caret placement.
      const label = document.createElement('div')
      label.className = 'math-label'
      label.contentEditable = 'false'
      label.textContent = 'LaTeX'
      dom.append(label)
    }
    dom.append(source, preview)

    let tex: string | null = null
    const draw = (node: PMNode) => {
      if (node.textContent === tex) return
      tex = node.textContent
      renderMath(preview, tex, displayMode)
    }
    draw(initial)

    return {
      dom,
      contentDOM: source,
      update: (node: PMNode) => {
        if (node.type !== initial.type) return false
        draw(node)
        return true
      },
      ignoreMutation: (m: MutationRecord | { type: 'selection'; target: Node }) =>
        m.type !== 'selection' && preview.contains(m.target),
    }
  }
}

export const mathInlineView = $view(mathInlineSchema.node, () => mathView(false))
export const mathBlockView = $view(mathBlockSchema.node, () => mathView(true))

const isMath = (node: PMNode | null | undefined) =>
  !!node && (node.type.name === 'math_inline' || node.type.name === 'math_block')

/** Places the caret at the end of the math node starting at `pos`. */
function enter(state: EditorState, pos: number, node: PMNode, atStart = false): Transaction {
  const inside = atStart ? pos + 1 : pos + 1 + node.content.size
  return state.tr.setSelection(TextSelection.create(state.doc, inside))
}

/** Marks the math node holding the caret as `.editing` (shows its source) and lets the caret step into math. */
export const mathEditing = $prose(() => new Plugin({
  key: new PluginKey('mdl-math-editing'),
  props: {
    decorations(state) {
      const { $from, $to, empty } = state.selection
      const decos: Decoration[] = []
      // Like Typora, inline math also shows its source while the caret touches it,
      // so the caret sits next to text instead of next to rendered math.
      if (empty) {
        const before = $from.nodeBefore
        const after = $from.nodeAfter
        if (before?.type.name === 'math_inline') decos.push(Decoration.node($from.pos - before.nodeSize, $from.pos, { class: 'editing' }))
        if (after?.type.name === 'math_inline') decos.push(Decoration.node($from.pos, $from.pos + after.nodeSize, { class: 'editing' }))
      }
      for (const $pos of [$from, $to]) {
        for (let d = $pos.depth; d > 0; d--) {
          const node = $pos.node(d)
          if (!isMath(node)) continue
          const start = $pos.before(d)
          if (!decos.some((x) => x.from === start)) decos.push(Decoration.node(start, start + node.nodeSize, { class: 'editing' }))
        }
      }
      return decos.length ? DecorationSet.create(state.doc, decos) : null
    },
    handleClickOn(view, _pos, node, nodePos, event) {
      if (!isMath(node)) return false
      if (!(event.target as HTMLElement).closest('.math-render')) return false
      view.dispatch(enter(view.state, nodePos, node))
      view.focus()
      return true
    },
    handleKeyDown(view, event) {
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false
      const { state } = view
      const { selection } = state
      if (!selection.empty) return false
      const { $from } = selection
      if (event.key === 'ArrowRight' && isMath($from.nodeAfter)) {
        view.dispatch(enter(state, $from.pos, $from.nodeAfter!, true))
        return true
      }
      if (event.key === 'ArrowLeft' && isMath($from.nodeBefore)) {
        view.dispatch(enter(state, $from.pos - $from.nodeBefore!.nodeSize, $from.nodeBefore!))
        return true
      }
      // Moving vertically into a hidden math block from the block above/below.
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && view.endOfTextblock(event.key === 'ArrowDown' ? 'down' : 'up')) {
        const down = event.key === 'ArrowDown'
        const depth = $from.depth
        const index = $from.index(depth - 1) + (down ? 1 : -1)
        const parent = $from.node(depth - 1)
        if (index < 0 || index >= parent.childCount) return false
        const sibling = parent.child(index)
        if (sibling.type.name !== 'math_block') return false
        const pos = down ? $from.after(depth) : $from.before(depth) - sibling.nodeSize
        view.dispatch(enter(state, pos, sibling, down))
        return true
      }
      return false
    },
  },
}))

const mathRevertKey = new PluginKey<number | null>('mdl-math-revert')

function revertInlineMath(view: EditorView) {
  const caret = mathRevertKey.getState(view.state)
  if (caret == null) return false
  return undoInputRule(view.state, (tr) =>
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, caret)).scrollIntoView()))
}

function revertOnEscape(view: EditorView, event: KeyboardEvent) {
  return event.key === 'Escape' && !event.isComposing && !event.altKey && !event.ctrlKey &&
    !event.metaKey && !event.shiftKey && revertInlineMath(view)
}

const mathRevert = $prose(() => new Plugin<number | null>({
  key: mathRevertKey,
  state: {
    init: () => null,
    apply(tr, previous) {
      return tr.getMeta(mathRevertKey) ?? (tr.docChanged || tr.selectionSet ? null : previous)
    },
  },
  props: { handleKeyDown: revertOnEscape },
  view(view) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'popup popup-button math-revert'
    button.setAttribute('aria-keyshortcuts', 'Escape')
    button.hidden = true
    const key = document.createElement('kbd')
    key.setAttribute('aria-hidden', 'true')
    key.textContent = 'esc'
    button.append(key, 'revert changes')
    document.body.append(button)

    const scroller = view.dom.closest('#scroller')
    let frame = 0
    function position() {
      frame = 0
      if (mathRevertKey.getState(view.state) == null ||
          (!view.hasFocus() && document.activeElement !== button) || !view.dom.getClientRects().length) {
        button.hidden = true
        return
      }

      const caret = view.coordsAtPos(view.state.selection.head)
      const bounds = scroller?.getBoundingClientRect()
      const left = (bounds?.left ?? 0) + 4
      const right = (bounds?.right ?? window.innerWidth) - 4
      const top = (bounds?.top ?? 0) + 4
      const bottom = (bounds?.bottom ?? window.innerHeight) - 4
      button.hidden = caret.bottom <= top || caret.top >= bottom
      if (button.hidden) return

      const above = caret.top - button.offsetHeight - 4
      button.style.top = `${above >= top ? above : caret.bottom + 4}px`
      button.style.left = `${Math.max(left, Math.min(caret.left - 4, right - button.offsetWidth))}px`
    }

    function schedulePosition() {
      if (!frame) frame = requestAnimationFrame(position)
    }

    button.addEventListener('mousedown', (event) => event.preventDefault())
    button.addEventListener('click', () => { if (revertInlineMath(view)) view.focus() })
    button.addEventListener('keydown', (event) => {
      if (!revertOnEscape(view, event)) return
      event.preventDefault()
      view.focus()
    })
    button.addEventListener('blur', schedulePosition)
    view.dom.addEventListener('focus', schedulePosition)
    view.dom.addEventListener('blur', schedulePosition)
    document.addEventListener('scroll', schedulePosition, true)
    window.addEventListener('resize', schedulePosition)

    return {
      update() {
        if (mathRevertKey.getState(view.state) == null) button.hidden = true
        else schedulePosition()
      },
      destroy() {
        cancelAnimationFrame(frame)
        view.dom.removeEventListener('focus', schedulePosition)
        view.dom.removeEventListener('blur', schedulePosition)
        document.removeEventListener('scroll', schedulePosition, true)
        window.removeEventListener('resize', schedulePosition)
        button.remove()
      },
    }
  },
}))

/** Typing `$x^2$` turns into inline math (unless the `$` is escaped). */
export const mathInlineInputRule = $inputRule((ctx) =>
  new InputRule(/(?<![\\$\w])\$([^\s$](?:[^$]*[^\s$\\])?)\$$/, (state, match, start, end) => {
    const type = mathInlineSchema.type(ctx)
    const { parent } = state.doc.resolve(start)
    if (parent.type.spec.code || parent.isInline || inInlineCode(state, start, end)) return null
    const node = type.create(null, state.schema.text(match[1]))
    const tr = state.tr.replaceWith(start, end, node)
    const after = start + node.nodeSize
    if (!tr.doc.resolve(after).nodeAfter?.text?.startsWith(' ')) tr.insertText(' ', after)
    return tr.setSelection(TextSelection.create(tr.doc, after + 1))
      .setMeta(mathRevertKey, start + match[0].length)
  }))

/** `$$` + Enter on an empty line opens a math block. */
export const mathBlockKeymap = $prose((ctx) => keymap({
  Enter: (state, dispatch) => {
    const { $from, empty } = state.selection
    if (!empty || $from.parent.type.name !== 'paragraph' || $from.parent.textContent.trim() !== '$$' || tableAt(state)) return false
    if (dispatch) {
      const start = $from.before()
      const tr = state.tr.replaceWith(start, $from.after(), mathBlockSchema.type(ctx).create())
      dispatch(tr.setSelection(TextSelection.create(tr.doc, start + 1)).scrollIntoView())
    }
    return true
  },
}))

/** Leaves a math or code block for the line below it (creating one if needed). */
function exitBlock(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, trimTrailingNewline: boolean) {
  const { $from } = state.selection
  const block = $from.parent
  if (!dispatch) return true
  let tr = state.tr
  let blockEnd = $from.after()
  if (trimTrailingNewline && block.textContent.endsWith('\n')) {
    const end = $from.end()
    tr = tr.delete(end - 1, end)
    blockEnd -= 1
  }
  const next = tr.doc.resolve(blockEnd).nodeAfter
  if (next?.type.name === 'paragraph' && next.content.size === 0) {
    tr.setSelection(TextSelection.create(tr.doc, blockEnd + 1))
  } else {
    tr.insert(blockEnd, state.schema.nodes.paragraph.create())
    tr.setSelection(TextSelection.create(tr.doc, blockEnd + 1))
  }
  dispatch(tr.scrollIntoView())
  return true
}

const inLeavableBlock = (state: EditorState) => {
  const { $from, empty } = state.selection
  const name = $from.parent.type.name
  return empty && (name === 'math_block' || name === 'code_block')
}

/**
 * Getting out of math and code blocks: Enter on an empty last line, ⌘↩, or
 * ↓ on the last line of a block that nothing follows.
 */
export const leaveBlockKeymap = $prose(() => keymap({
  Enter: (state, dispatch) => {
    if (!inLeavableBlock(state)) return false
    const { $from } = state.selection
    const atEnd = $from.parentOffset === $from.parent.content.size
    if (!atEnd || !$from.parent.textContent.endsWith('\n')) return false
    return exitBlock(state, dispatch, true)
  },
  'Mod-Enter': (state, dispatch) => (inLeavableBlock(state) ? exitBlock(state, dispatch, false) : false),
  ArrowDown: (state, dispatch) => {
    if (!inLeavableBlock(state)) return false
    const { $from } = state.selection
    const onLastLine = !$from.parent.textContent.slice($from.parentOffset).includes('\n')
    const isLast = $from.index($from.depth - 1) === $from.node($from.depth - 1).childCount - 1
    return onLastLine && isLast ? exitBlock(state, dispatch, false) : false
  },
}))

/** Wraps the selection in inline math, or inserts an empty formula. */
export function insertMathInline(view: EditorView) {
  const { state } = view
  const type = state.schema.nodes.math_inline
  const { from, to } = state.selection
  const text = state.doc.textBetween(from, to, ' ')
  const node = type.create(null, text ? state.schema.text(text) : undefined)
  const tr = state.tr.replaceSelectionWith(node, false)
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + 1 + node.content.size)).scrollIntoView())
}

export function insertMathBlock(view: EditorView) {
  const { state } = view
  const { $from } = state.selection
  const node = state.schema.nodes.math_block.create()
  const inTable = !!tableAt(state) // cells can't hold a block: it goes below the table
  const empty = !inTable && $from.parent.isTextblock && $from.parent.content.size === 0 && $from.depth >= 1
  const at = empty ? $from.before() : $from.after(inTable ? 1 : Math.max(1, $from.depth))
  const tr = empty ? state.tr.replaceWith(at, $from.after(), node) : state.tr.insert(at, node)
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView())
}

export const math = [
  remarkMathPlugin,
  mathInlineSchema,
  mathBlockSchema,
  mathInlineView,
  mathBlockView,
  mathEditing,
  mathRevert,
  mathInlineInputRule,
  mathBlockKeymap,
  leaveBlockKeymap,
].flat()
