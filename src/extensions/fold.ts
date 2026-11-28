/**
 * Folding: a small arrow next to each heading hides everything up to the next
 * heading of the same or a higher level. Only the view changes – the
 * Markdown is untouched – and folds reset when another file is loaded.
 */
import type { Node as PMNode } from '@milkdown/kit/prose/model'
import { type EditorState, Plugin, PluginKey, Selection, TextSelection, type Transaction } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'

interface Section {
  /** Position of the heading (a top-level block). */
  pos: number
  heading: PMNode
  /** Where the section's body starts and ends (end = next heading of same/higher level). */
  bodyFrom: number
  bodyTo: number
}

interface FoldState { folded: number[] }

const foldKey = new PluginKey<FoldState>('mdl-fold')

/** The top-level heading sections of `doc`. */
function sections(doc: PMNode): Section[] {
  const heads: { pos: number; node: PMNode }[] = []
  doc.forEach((node, pos) => { if (node.type.name === 'heading') heads.push({ pos, node }) })
  return heads.map(({ pos, node }, i) => {
    const level = node.attrs.level as number
    const next = heads.slice(i + 1).find((h) => (h.node.attrs.level as number) <= level)
    return { pos, heading: node, bodyFrom: pos + node.nodeSize, bodyTo: next ? next.pos : doc.content.size }
  })
}

const foldedOf = (state: EditorState) => foldKey.getState(state)?.folded ?? []
const setFolded = (tr: Transaction, folded: number[]) => tr.setMeta(foldKey, folded)

/** The section the caret is in: its heading, or the nearest heading above. */
function currentSection(state: EditorState) {
  const { $from } = state.selection
  const at = $from.depth ? $from.before(1) : $from.pos
  return sections(state.doc).filter((s) => s.pos <= at).pop() ?? null
}

/** Folds the caret's section (the caret moves onto its heading). */
export function foldCurrent(view: EditorView) {
  const section = currentSection(view.state)
  if (!section || section.bodyFrom >= section.bodyTo) return false
  const tr = setFolded(view.state.tr, [...new Set([...foldedOf(view.state), section.pos])])
  tr.setSelection(TextSelection.create(tr.doc, section.pos + section.heading.nodeSize - 1))
  view.dispatch(tr.scrollIntoView())
  return true
}

/** Unfolds the caret's section and every section folded inside it. */
export function unfoldCurrent(view: EditorView) {
  const section = currentSection(view.state)
  if (!section) return false
  view.dispatch(setFolded(view.state.tr, foldedOf(view.state).filter((p) => p < section.pos || p >= section.bodyTo)))
  return true
}

export function foldAll(view: EditorView) {
  const all = sections(view.state.doc).filter((s) => s.bodyFrom < s.bodyTo)
  const tr = setFolded(view.state.tr, all.map((s) => s.pos))
  // Keep the caret visible: on the heading of the outermost folded section around it.
  const at = view.state.selection.from
  const around = all.find((s) => s.bodyFrom <= at && at <= s.bodyTo)
  if (around) tr.setSelection(TextSelection.create(tr.doc, around.pos + around.heading.nodeSize - 1))
  view.dispatch(tr)
}

export function unfoldAll(view: EditorView) {
  view.dispatch(setFolded(view.state.tr, []))
}

/** Reveals a position targeted by a search or navigation command. */
export function revealFoldAt(view: EditorView, pos: number) {
  const folded = foldedOf(view.state)
  if (!folded.length) return
  const containing = new Set(sections(view.state.doc).filter((s) => s.bodyFrom <= pos && pos < s.bodyTo).map((s) => s.pos))
  const next = folded.filter((p) => !containing.has(p))
  if (next.length !== folded.length) view.dispatch(setFolded(view.state.tr, next))
}

function toggle(view: EditorView, headingPos: number) {
  const folded = foldedOf(view.state)
  const isFolded = folded.includes(headingPos)
  const tr = setFolded(view.state.tr, isFolded ? folded.filter((p) => p !== headingPos) : [...folded, headingPos])
  const section = sections(view.state.doc).find((s) => s.pos === headingPos)
  const sel = view.state.selection
  // Folding the section the caret is in: put the caret on the heading.
  if (!isFolded && section && sel.from >= section.bodyFrom && sel.from <= section.bodyTo) {
    tr.setSelection(TextSelection.create(tr.doc, headingPos + section.heading.nodeSize - 1))
  }
  view.dispatch(tr)
}

/** Toggles the heading that contains `pos` (where a widget sits). */
function toggleAt(view: EditorView, pos: number | undefined) {
  if (pos === undefined) return
  const $pos = view.state.doc.resolve(pos)
  if ($pos.depth >= 1) toggle(view, $pos.before(1))
}

/** Positions hidden by the current folds, as [from, to) ranges. */
function hiddenRanges(state: EditorState) {
  const folded = new Set(foldedOf(state))
  return sections(state.doc).filter((s) => folded.has(s.pos)).map((s) => [s.bodyFrom, s.bodyTo] as const)
}

const arrow = '<svg viewBox="0 0 10 10" width="10" height="10"><path d="M3 2l3.5 3L3 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'

export const folding = $prose(() => new Plugin<FoldState>({
  key: foldKey,
  state: {
    init: () => ({ folded: [] }),
    apply(tr, value, _old, state) {
      let folded = value.folded
      if (tr.docChanged) {
        folded = folded.flatMap((p) => {
          const mapped = tr.mapping.mapResult(p, 1)
          if (mapped.deleted) return []
          const node = state.doc.nodeAt(mapped.pos)
          return node?.type.name === 'heading' && state.doc.resolve(mapped.pos).depth === 0 ? [mapped.pos] : []
        })
      }
      const meta = tr.getMeta(foldKey) as number[] | undefined
      if (meta) folded = meta
      return { folded }
    },
  },
  // A caret that ends up inside a folded section (outline, palette, undo…) unfolds it.
  appendTransaction(_trs, _old, state) {
    const { from } = state.selection
    const folded = foldedOf(state)
    if (!folded.length) return null
    const inside = sections(state.doc).filter((s) => folded.includes(s.pos) && from > s.bodyFrom && from < s.bodyTo)
    if (!inside.length) return null
    return setFolded(state.tr, folded.filter((p) => !inside.some((s) => s.pos === p)))
  },
  props: {
    decorations(state) {
      const folded = new Set(foldedOf(state))
      const decos: Decoration[] = []
      for (const s of sections(state.doc)) {
        if (s.bodyFrom >= s.bodyTo) continue // nothing under this heading
        const isFolded = folded.has(s.pos)
        decos.push(Decoration.widget(s.pos + 1, (view, getPos) => {
          const button = document.createElement('span')
          button.className = 'fold-toggle'
          button.contentEditable = 'false'
          button.title = isFolded ? 'Unfold section (⌥⌘→)' : 'Fold section (⌥⌘←)'
          button.innerHTML = arrow
          button.addEventListener('mousedown', (e) => {
            e.preventDefault()
            toggleAt(view, getPos())
          })
          return button
        }, { side: -2, key: `fold-${isFolded}`, ignoreSelection: true }))
        if (!isFolded) continue
        decos.push(Decoration.node(s.pos, s.bodyFrom, { class: 'is-folded' }))
        let blocks = 0
        state.doc.nodesBetween(s.bodyFrom, s.bodyTo, (node, pos) => {
          if (pos < s.bodyFrom) return false
          decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'fold-hidden' }))
          blocks++
          return false
        })
        decos.push(Decoration.widget(s.bodyFrom - 1, (view, getPos) => {
          const badge = document.createElement('span')
          badge.className = 'fold-badge'
          badge.contentEditable = 'false'
          badge.textContent = `⋯ ${blocks}`
          badge.title = `${blocks} hidden ${blocks === 1 ? 'block' : 'blocks'} — click to unfold`
          badge.addEventListener('mousedown', (e) => {
            e.preventDefault()
            toggleAt(view, getPos())
          })
          return badge
        }, { side: 1, key: `fold-badge-${blocks}`, ignoreSelection: true }))
      }
      return decos.length ? DecorationSet.create(state.doc, decos) : null
    },
    handleKeyDown(view, event) {
      // Arrow keys jump over folded sections instead of landing inside them.
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false
      const down = event.key === 'ArrowDown'
      if (!view.endOfTextblock(down ? 'down' : 'up')) return false
      const { $from } = view.state.selection
      if ($from.depth === 0) return false
      const blockEdge = down ? $from.after(1) : $from.before(1)
      const range = hiddenRanges(view.state).find(([from, to]) => (down ? from === blockEdge : to === blockEdge))
      if (!range) return false
      const target = down ? range[1] : range[0]
      if (down && !view.state.doc.resolve(target).nodeAfter) return false
      // Into the first place after the fold, or the end of the heading before it.
      view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(target), down ? 1 : -1)).scrollIntoView())
      return true
    },
  },
}))
