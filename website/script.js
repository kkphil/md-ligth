// md-light website: the Markdown glyph field behind the hero and the typing demo.
(() => {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  // ------------------------------------------------------------ glyph field
  // Markdown characters that light up around the pointer (or a wandering spot).

  const canvas = document.querySelector('.glyphs')
  if (canvas) {
    const hero = canvas.parentElement
    const ctx = canvas.getContext('2d')
    const RAMP = ['', '·', ':', '-', '=', '+', '*', '#']
    const CELL_W = 16
    const CELL_H = 20
    let w = 0
    let h = 0
    let ink = '#003049'
    let accent = '#c1121f'
    const spot = { x: 0, y: 0 }
    const target = { x: 0, y: 0 }
    let pointer = false
    let running = false
    let visible = true
    // Text blocks in the hero: glyphs are dimmed behind them so the copy stays readable.
    let textRects = []

    const readColors = () => {
      const s = getComputedStyle(document.documentElement)
      ink = s.getPropertyValue('--ink').trim() || ink
      accent = s.getPropertyValue('--accent').trim() || accent
    }
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      w = hero.clientWidth
      h = hero.clientHeight
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.font = '500 13px ui-monospace, "SF Mono", Menlo, monospace'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      if (!spot.x) { spot.x = target.x = w * 0.78; spot.y = target.y = h * 0.32 }
      const base = hero.getBoundingClientRect()
      textRects = [...hero.querySelectorAll('.hero-text > *')].map((el) => {
        const r = el.getBoundingClientRect()
        return { x0: r.left - base.left - 10, x1: r.right - base.left + 10, y0: r.top - base.top - 6, y1: r.bottom - base.top + 6 }
      })
    }
    const behindText = (x, y) => textRects.some((r) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1)

    const draw = (t) => {
      ctx.clearRect(0, 0, w, h)
      const radius = Math.min(220, Math.max(140, w * 0.14))
      const cols = Math.ceil(w / CELL_W)
      const rows = Math.ceil(h / CELL_H)
      for (let r = 0; r < rows; r++) {
        const y = r * CELL_H + CELL_H / 2
        const dy = (y - spot.y) / radius
        if (Math.abs(dy) > 1.05) continue
        for (let c = 0; c < cols; c++) {
          const x = c * CELL_W + CELL_W / 2
          const dx = (x - spot.x) / radius
          const d = Math.sqrt(dx * dx + dy * dy)
          if (d >= 1) continue
          // A soft spot with a slow ripple running through it.
          let v = (1 - d) * (0.78 + 0.22 * Math.sin(t / 420 - d * 9 + (c * 7 + r * 13) % 5))
          v = Math.max(0, Math.min(0.999, v))
          const glyph = RAMP[Math.floor(v * RAMP.length)]
          if (!glyph) continue
          const dim = behindText(x, y)
          ctx.globalAlpha = (0.25 + v * 0.75) * (dim ? 0.16 : 1)
          ctx.fillStyle = v > 0.62 && !dim ? accent : ink
          ctx.fillText(glyph, x, y)
        }
      }
      ctx.globalAlpha = 1
    }

    const tick = (t) => {
      if (!running) return
      if (!pointer) {
        // Wander slowly when nobody is pointing.
        target.x = w * (0.5 + 0.36 * Math.sin(t / 5200))
        target.y = h * (0.42 + 0.22 * Math.sin(t / 3700 + 1.3))
      }
      spot.x += (target.x - spot.x) * 0.08
      spot.y += (target.y - spot.y) * 0.08
      draw(t)
      requestAnimationFrame(tick)
    }
    const start = () => {
      if (running || reduceMotion || !visible || document.hidden) return
      running = true
      requestAnimationFrame(tick)
    }
    const stop = () => { running = false }

    hero.addEventListener('pointermove', (e) => {
      const rect = hero.getBoundingClientRect()
      target.x = e.clientX - rect.left
      target.y = e.clientY - rect.top
      pointer = true
    })
    hero.addEventListener('pointerleave', () => { pointer = false })
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      if (visible) start(); else stop()
    }).observe(hero)
    document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()))
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readColors(); if (reduceMotion) draw(0) })
    window.addEventListener('resize', () => { resize(); if (reduceMotion) draw(0) })

    readColors()
    resize()
    if (reduceMotion) draw(0)
    else start()
  }

  // ------------------------------------------------------------ typing demo
  // Types a short note; each line is formatted as soon as its Markdown is complete,
  // the way md-light does it.

  const doc = document.querySelector('.demo-doc')
  if (!doc) return
  const words = document.querySelector('.demo-words')
  const edited = document.querySelector('.demo-edited')

  const LINES = [
    '# Lecture 08 — Spanning Trees',
    'Kruskal adds the **lightest** edge -> unless it closes a cycle.',
    'Runtime: $O(E \\log E)$ with ==union–find==.',
    '- [x] Read chapter 23',
    '- [ ] Exercise sheet 8',
    '> [!TIP] Prim is faster on dense graphs.',
  ]

  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
  const inline = (text) => esc(text)
    .replace(/-&gt; /g, '→ ')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/==([^=]+)==/g, '<mark>$1</mark>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\$([^$]+)\$/g, (_m, tex) => `<span class="math">${tex.replace(/\\(log|min|max)/g, '<span class="up">$1</span>')}</span>`)

  /** HTML for one line: block Markdown applies once its marker and a space are typed. */
  function render(line, current) {
    const caret = current ? '<span class="caret"></span>' : ''
    let m
    if ((m = /^(#{1,6}) (.*)$/.exec(line))) {
      const level = Math.min(m[1].length, 2)
      const hint = current ? `<span class="hint">${m[1]}</span>` : ''
      return `<h${level}>${hint}${inline(m[2])}${caret}</h${level}>`
    }
    if ((m = /^- \[( |x)\] (.*)$/.exec(line))) return `<ul><li class="${m[1] === 'x' ? 'done' : ''}">${inline(m[2])}${caret}</li></ul>`
    if ((m = /^- (.*)$/.exec(line))) return `<ul><li class="bullet">${inline(m[1])}${caret}</li></ul>`
    if ((m = /^> \[!TIP\] (.*)$/.exec(line))) return `<blockquote><b>💡 Tip</b>${inline(m[1])}${caret}</blockquote>`
    if ((m = /^> (.*)$/.exec(line))) return `<blockquote>${inline(m[1])}${caret}</blockquote>`
    return `<p>${inline(line)}${caret}</p>`
  }

  const countWords = () => (doc.textContent.match(/[\p{L}\p{N}]+/gu) || []).length
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  let inView = true
  new IntersectionObserver(([e]) => { inView = e.isIntersecting }).observe(doc)
  const whenVisible = async () => { while (!inView || document.hidden) await sleep(300) }

  /** Replaces `el` with the element described by `html` and returns the new one. */
  function swap(el, html) {
    const t = document.createElement('template')
    t.innerHTML = html
    const next = t.content.firstElementChild
    el.replaceWith(next)
    return next
  }

  function showFinal() {
    doc.innerHTML = LINES.map((l) => render(l, false)).join('')
    words.textContent = countWords()
    edited.hidden = true
  }

  async function play() {
    for (;;) {
      doc.innerHTML = ''
      doc.style.opacity = 1
      edited.hidden = true
      words.textContent = 0
      await sleep(700)
      for (const line of LINES) {
        let el = document.createElement('p')
        doc.append(el)
        let typed = ''
        for (const ch of line) {
          await whenVisible()
          typed += ch
          el = swap(el, render(typed, true))
          edited.hidden = false
          words.textContent = countWords()
          await sleep(ch === ' ' ? 70 : 28 + Math.random() * 46)
        }
        swap(el, render(typed, false))
        await sleep(380)
      }
      await sleep(4200)
      doc.style.transition = 'opacity .5s'
      doc.style.opacity = 0
      await sleep(600)
    }
  }

  if (reduceMotion) showFinal()
  else play()
})()
