import { closeHistory } from '@milkdown/kit/prose/history'
import { Fragment, type Node as PMNode, Slice } from '@milkdown/kit/prose/model'
import { NodeSelection, Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { dropPoint } from '@milkdown/kit/prose/transform'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'

interface ImageDrag {
  pointer: number
  x: number
  y: number
  from: number
  to: number
  node: PMNode
  active: boolean
}

function imageElement(target: EventTarget | null) {
  return target instanceof HTMLImageElement ? target.closest<HTMLElement>('.image-draggable') : null
}

function dropSite(view: EditorView, drag: ImageDrag, x: number, y: number) {
  const { doc, schema } = view.state
  const hovered = document.elementFromPoint(x, y)
  let pos: number
  if (hovered && view.dom.contains(hovered)) {
    const hit = view.posAtCoords({ left: x, top: y })
    if (!hit) return null
    pos = hit.pos
  } else if (hovered && view.dom.closest('#editor')?.contains(hovered) && y >= view.dom.getBoundingClientRect().bottom) {
    pos = doc.content.size
  } else return null

  const $pos = doc.resolve(pos)
  if (drag.node.isBlock && $pos.depth > 0 && $pos.parent.isTextblock) {
    const before = $pos.before()
    const after = $pos.after()
    const block = view.nodeDOM(before)
    if ($pos.parent.type === schema.nodes.paragraph && !$pos.parent.content.size &&
        $pos.node(-1).canReplaceWith($pos.index(-1), $pos.index(-1) + 1, drag.node.type)) {
      return { from: before, to: after }
    }
    if (block instanceof HTMLElement) {
      const rect = block.getBoundingClientRect()
      pos = y < (rect.top + rect.bottom) / 2 ? before : after
    }
  }
  const site = dropPoint(doc, pos, new Slice(Fragment.from(drag.node), 0, 0))
  return site === null || (site >= drag.from && site <= drag.to) ? null : { from: site, to: site }
}

/** Tauri handles file drops itself. Use pointer events to move existing editor images. */
export const imageDragging = $prose(() => new Plugin({
  key: new PluginKey('mdl-image-dragging'),
  props: {
    handleDOMEvents: {
      dragstart(_view, event) {
        if (!imageElement(event.target)) return false
        event.preventDefault()
        return true
      },
    },
  },
  view(view) {
    const guide = document.createElement('div')
    guide.className = 'image-drop-guide'
    guide.hidden = true
    document.body.append(guide)
    let drag: ImageDrag | null = null

    function start(event: PointerEvent) {
      const element = imageElement(event.target)
      if (!element || event.button !== 0 || !event.isPrimary || event.pointerType === 'touch') return
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const { state } = view
      const { doc, schema } = state
      let from = view.posAtDOM(element, 0)
      const image = doc.nodeAt(from)
      if (!image || view.nodeDOM(from) !== element) return

      // Stop WebKit from starting a text selection before the drag threshold.
      event.preventDefault()
      view.focus()
      const selection = NodeSelection.create(doc, from)
      if (!selection.eq(state.selection)) view.dispatch(state.tr.setSelection(selection).setMeta('pointer', true))

      const $from = doc.resolve(from)
      let node = image
      let size = image.nodeSize
      // Move the entire image-only paragraph when its parent permits removing it.
      if ($from.depth > 0 && $from.parent.type === schema.nodes.paragraph && $from.parent.childCount === 1 &&
          $from.node(-1).canReplace($from.index(-1), $from.index(-1) + 1)) {
        node = $from.parent
        from = $from.before()
        size = node.nodeSize
      }
      drag = { from, to: from + size, node, pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false }
    }

    function stop() {
      drag = null
      guide.hidden = true
      view.dom.classList.remove('dragging-image')
    }

    function preventTextSelection(event: Event) {
      if (drag) event.preventDefault()
    }

    function move(event: PointerEvent) {
      if (!drag || drag.pointer !== event.pointerId) return
      if (!(event.buttons & 1)) return stop()
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return
        drag.active = true
        view.dom.classList.add('dragging-image')
      }
      event.preventDefault()
      const site = dropSite(view, drag, event.clientX, event.clientY)
      guide.hidden = !site
      if (!site) return
      const at = view.coordsAtPos(site.from)
      const editor = view.dom.getBoundingClientRect()
      guide.style.left = `${drag.node.isBlock ? editor.left : at.left}px`
      guide.style.top = `${at.top}px`
      guide.style.width = `${drag.node.isBlock ? editor.width : 2}px`
      guide.style.height = `${drag.node.isBlock ? 2 : Math.max(12, at.bottom - at.top)}px`
    }

    function drop(event: PointerEvent) {
      if (!drag || drag.pointer !== event.pointerId) return
      const current = drag
      stop()
      if (!current.active) return
      const site = dropSite(view, current, event.clientX, event.clientY)
      if (!site) return
      event.preventDefault()
      const { state } = view
      const tr = closeHistory(state.tr).delete(current.from, current.to)
      const from = tr.mapping.map(site.from)
      const to = tr.mapping.map(site.to)
      const before = tr.doc
      tr.replaceRangeWith(from, to, current.node)
      if (tr.doc.eq(before) || tr.doc.eq(state.doc)) return
      const at = tr.doc.nodeAt(from)
      if (at?.eq(current.node)) {
        tr.setSelection(NodeSelection.create(tr.doc, from + (at.type === state.schema.nodes.paragraph ? 1 : 0)))
      }
      view.focus()
      view.dispatch(tr.setMeta('uiEvent', 'drop').scrollIntoView())
    }

    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !drag?.active) return
      event.preventDefault()
      event.stopPropagation()
      stop()
    }

    view.dom.addEventListener('pointerdown', start)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', drop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('selectstart', preventTextSelection, true)
    return {
      update(view, prev) {
        if (drag && prev.doc !== view.state.doc) stop()
      },
      destroy() {
        stop()
        view.dom.removeEventListener('pointerdown', start)
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', drop)
        window.removeEventListener('pointercancel', stop)
        window.removeEventListener('blur', stop)
        window.removeEventListener('keydown', escape, true)
        window.removeEventListener('selectstart', preventTextSelection, true)
        guide.remove()
      },
    }
  },
}))
