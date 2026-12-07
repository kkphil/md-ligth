import { closeHistory } from '@milkdown/kit/prose/history'
import type { Node as PMNode } from '@milkdown/kit/prose/model'
import { type EditorState, Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state'
import { $prose } from '@milkdown/kit/utils'

const listStyles = {
  bullet: { marker: '-', label: 'Bulleted list' },
  ordered: { marker: '1.', label: 'Numbered list' },
  task: { marker: '☐', label: 'To-do list' },
} as const
type ListStyle = keyof typeof listStyles

interface ListContext { node: PMNode; pos: number; style: ListStyle }

function listAtItemStart(state: EditorState): ListContext | null {
  const { selection, schema } = state
  if (!(selection instanceof TextSelection) || !selection.empty) return null
  const { $head } = selection
  const { paragraph, list_item, bullet_list, ordered_list } = schema.nodes
  if ($head.parentOffset !== 0 || $head.parent.type !== paragraph || $head.depth < 3) return null
  const item = $head.node(-1)
  if (item.type !== list_item || $head.index(-1) !== 0) return null
  const node = $head.node(-2)
  if (node.type !== bullet_list && node.type !== ordered_list) return null
  const style = item.attrs.checked != null ? 'task' : node.type === ordered_list ? 'ordered' : 'bullet'
  return { node, pos: $head.before(-2), style }
}

function changeListStyle(state: EditorState, { node, pos }: ListContext, style: ListStyle) {
  const ordered = style === 'ordered'
  const type = ordered ? state.schema.nodes.ordered_list : state.schema.nodes.bullet_list
  const order = node.attrs.order ?? 1
  const tr = closeHistory(state.tr)
  // Change the wrappers in place so the caret and all nested content keep their positions.
  if (node.type !== type) tr.setNodeMarkup(pos, type, { spread: node.attrs.spread, order })
  node.forEach((item, offset, index) => {
    const checked = style === 'task' ? item.attrs.checked ?? false : null
    const label = ordered ? `${order + index}.` : '•'
    const listType = ordered ? 'ordered' : 'bullet'
    if (item.attrs.checked === checked && item.attrs.label === label && item.attrs.listType === listType) return
    tr.setNodeMarkup(pos + 1 + offset, undefined, { ...item.attrs, checked, label, listType })
  })
  return tr
}

export const listToolbar = $prose(() => new Plugin({
  key: new PluginKey('mdl-list-toolbar'),
  view(view) {
    const bar = document.createElement('div')
    bar.className = 'list-toolbar'
    bar.hidden = true
    const trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.className = 'popup popup-button list-trigger'
    trigger.setAttribute('aria-expanded', 'false')
    const marker = document.createElement('span')
    const arrow = document.createElement('span')
    arrow.className = 'list-arrow'
    arrow.setAttribute('aria-hidden', 'true')
    arrow.textContent = '▾'
    trigger.append(marker, arrow)

    const picker = document.createElement('div')
    picker.className = 'popup list-picker'
    picker.setAttribute('role', 'group')
    picker.setAttribute('aria-label', 'List styles')
    picker.hidden = true
    const options = (Object.keys(listStyles) as ListStyle[]).map((style) => {
      const { marker, label } = listStyles[style]
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = marker
      button.setAttribute('aria-label', label)
      button.addEventListener('click', () => {
        const context = listAtItemStart(view.state)
        if (!context) return
        const tr = changeListStyle(view.state, context, style)
        closePicker()
        view.focus()
        if (tr.docChanged) view.dispatch(tr)
      })
      picker.append(button)
      return { button, style }
    })
    bar.append(trigger, picker)
    document.body.append(bar)

    const scroller = view.dom.closest('#scroller')
    const hoverPadding = 8
    let frame = 0
    let hoverBounds: { left: number; top: number; right: number; bottom: number } | null = null
    function closePicker() {
      hoverBounds = null
      picker.hidden = true
      trigger.setAttribute('aria-expanded', 'false')
    }

    function position() {
      frame = 0
      const context = view.hasFocus() || bar.contains(document.activeElement) ? listAtItemStart(view.state) : null
      if (!context || !view.dom.getClientRects().length) {
        bar.hidden = true
        closePicker()
        return
      }

      const caret = view.coordsAtPos(view.state.selection.head)
      const bounds = scroller?.getBoundingClientRect()
      const minX = (bounds?.left ?? 0) + 4
      const maxX = (bounds?.right ?? window.innerWidth) - 4
      const minY = (bounds?.top ?? 0) + 4
      const maxY = (bounds?.bottom ?? window.innerHeight) - 4
      if (caret.bottom <= minY || caret.top >= maxY) {
        bar.hidden = true
        closePicker()
        return
      }

      const { label, marker: symbol } = listStyles[context.style]
      marker.textContent = symbol
      trigger.setAttribute('aria-label', `Change list style (current: ${label})`)
      for (const { button, style } of options) button.setAttribute('aria-pressed', String(style === context.style))
      bar.hidden = false
      const { offsetWidth: triggerWidth, offsetHeight: triggerHeight } = trigger
      const above = caret.top - triggerHeight - 4
      const y = above >= minY ? above : caret.bottom + 4
      const x = Math.max(minX, Math.min(caret.left - 4, maxX - triggerWidth))
      bar.style.left = `${x}px`
      bar.style.top = `${y}px`
      if (picker.hidden) return

      const { offsetWidth: width, offsetHeight: height } = picker
      const opensAbove = y - height >= minY
      const side = x - width >= minX ? -width : triggerWidth
      const opensBeside = !opensAbove && x + side + width <= maxX
      const pickerX = opensBeside ? side : Math.max(minX - x, Math.min(0, maxX - x - width))
      const pickerY = opensAbove ? -height : opensBeside ? 0 : triggerHeight
      picker.style.left = `${pickerX}px`
      picker.style.top = `${pickerY}px`

      // Include the diagonal path between the controls without covering editor clicks.
      hoverBounds = {
        left: x + Math.min(0, pickerX) - hoverPadding,
        top: y + Math.min(0, pickerY) - hoverPadding,
        right: x + Math.max(triggerWidth, pickerX + width) + hoverPadding,
        bottom: y + Math.max(triggerHeight, pickerY + height) + hoverPadding,
      }
    }

    function schedulePosition() {
      if (!frame) frame = requestAnimationFrame(position)
    }

    function openPicker() {
      picker.hidden = false
      trigger.setAttribute('aria-expanded', 'true')
      schedulePosition()
    }

    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !bar.contains(event.target)) closePicker()
    }

    function dismissOnPointerMove(event: PointerEvent) {
      if (!hoverBounds || event.pointerType !== 'mouse' || bar.contains(document.activeElement)) return
      const { clientX, clientY } = event
      const { left, top, right, bottom } = hoverBounds
      if (clientX < left || clientX > right || clientY < top || clientY > bottom) closePicker()
    }

    function dismissOnPointerExit(event: PointerEvent) {
      if (event.pointerType === 'mouse' && !bar.contains(document.activeElement)) closePicker()
    }

    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || picker.hidden) return
      if (bar.contains(document.activeElement)) view.focus()
      closePicker()
    }

    bar.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse') openPicker()
    })
    bar.addEventListener('mousedown', (event) => event.preventDefault())
    bar.addEventListener('focusout', schedulePosition)
    trigger.addEventListener('click', openPicker)
    view.dom.addEventListener('focus', schedulePosition)
    view.dom.addEventListener('blur', schedulePosition)
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('pointermove', dismissOnPointerMove)
    document.documentElement.addEventListener('pointerleave', dismissOnPointerExit)
    document.addEventListener('keydown', dismissOnEscape)
    document.addEventListener('scroll', schedulePosition, true)
    window.addEventListener('resize', schedulePosition)
    const resizeObserver = new ResizeObserver(schedulePosition)
    resizeObserver.observe(view.dom)
    if (scroller) resizeObserver.observe(scroller)
    schedulePosition()

    return {
      update(view, prev) {
        if (!view.state.selection.eq(prev.selection)) closePicker()
        schedulePosition()
      },
      destroy() {
        cancelAnimationFrame(frame)
        resizeObserver.disconnect()
        view.dom.removeEventListener('focus', schedulePosition)
        view.dom.removeEventListener('blur', schedulePosition)
        document.removeEventListener('pointerdown', dismissOutside)
        document.removeEventListener('pointermove', dismissOnPointerMove)
        document.documentElement.removeEventListener('pointerleave', dismissOnPointerExit)
        document.removeEventListener('keydown', dismissOnEscape)
        document.removeEventListener('scroll', schedulePosition, true)
        window.removeEventListener('resize', schedulePosition)
        bar.remove()
      },
    }
  },
}))
