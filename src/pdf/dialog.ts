/** The PDF export sheet (⇧⌘E): layout options next to a preview of the pages. */
import { isMac } from '../platform'
import { DEFAULT_PDF_OPTIONS, FONT_SIZE, MARGINS, PAPERS, pageGeometry, pdfOptions, SCALE, type PdfOptions } from './options'
import { copyDocument, layOutPages } from './pages'

export interface PdfDialogHooks {
  options(): PdfOptions
  save(options: PdfOptions): void
  /** Asks where to put the PDF; null if cancelled. */
  pickPath(): Promise<string | null>
  /** Prints what is visible in print media. Resolves when the file is written. */
  print(path: string, paper: { width: number; height: number }): Promise<void>
  done(path: string): void
}

const html = String.raw

const choices = (list: Record<string, { label: string }>) =>
  Object.entries(list).map(([value, { label }]) => `<option value="${value}">${label}</option>`).join('')

const slider = (name: string, label: string, unit: string, { min, max, step }: typeof SCALE) => html`
  <div class="row"><span id="pdf-${name}">${label}</span>
    <span class="range">
      <input type="range" name="${name}" min="${min}" max="${max}" step="${step}" aria-labelledby="pdf-${name}">
      <input type="number" data-for="${name}" min="${min}" max="${max}" step="${step}" aria-labelledby="pdf-${name}"><small>${unit}</small>
    </span>
  </div>`

export function createPdfDialog(hooks: PdfDialogHooks) {
  const dialog = document.createElement('dialog')
  dialog.className = 'pdf-dialog'
  dialog.tabIndex = -1
  dialog.innerHTML = html`
    <form>
      <div class="pdf-preview" role="img" aria-label="Preview"></div>
      <div class="pdf-options settings">
        <header>
          <h2>Export as PDF</h2>
          <button type="button" class="close" data-act="close" title="Close (Esc)">✕</button>
        </header>

        <section>
          <h3>Page</h3>
          <label class="row"><span>Paper</span><select name="paper">${choices(PAPERS)}</select></label>
          <label class="row"><span>Orientation</span>
            <select name="landscape"><option value="">Portrait</option><option value="1">Landscape</option></select>
          </label>
          <div class="pdf-label" id="pdf-margins">Margins</div>
          <div class="segmented" role="radiogroup" aria-labelledby="pdf-margins">
            ${Object.entries(MARGINS).map(([value, { label, size }]) =>
              `<label><input type="radio" name="margins" value="${value}"><span>${label}<small>${size / 10} cm</small></span></label>`).join('')}
          </div>
        </section>

        <section>
          <h3>Size</h3>
          ${slider('fontSize', 'Font size', 'pt', FONT_SIZE)}
          ${slider('scale', 'Scale', '%', SCALE)}
          <p class="hint">Scale changes everything on the page, including images and spacing.</p>
        </section>

        <section>
          <h3>Page breaks</h3>
          <label class="check"><input type="checkbox" name="keepTables"> Keep tables on one page</label>
          <label class="check"><input type="checkbox" name="repeatHeaders"> Repeat table headers on every page</label>
          <label class="check"><input type="checkbox" name="keepCode"> Keep code blocks on one page</label>
          <label class="check"><input type="checkbox" name="splitParagraphs"> Allow page breaks inside paragraphs</label>
          <label class="check"><input type="checkbox" name="chapterPages"> Start a new page at every main heading</label>
          <p class="hint">Tables and code blocks larger than a page are always split.</p>
        </section>

        <section>
          <h3>Extras</h3>
          <label class="check"><input type="checkbox" name="pageNumbers"> Page numbers</label>
        </section>
      </div>
      <footer>
        <output class="pdf-count" role="status"></output>
        <button type="button" data-act="reset">Restore Defaults</button>
        <button type="button" data-act="close">Cancel</button>
        <button type="submit" class="primary">${isMac ? 'Export…' : 'Print…'}</button>
      </footer>
    </form>`
  document.body.append(dialog)

  const form = dialog.querySelector('form')!
  const preview = form.querySelector<HTMLElement>('.pdf-preview')!
  const count = form.querySelector<HTMLOutputElement>('.pdf-count')!
  const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!
  const numbers = [...form.querySelectorAll<HTMLInputElement>('[data-for]')]
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement

  let options = hooks.options()
  let source: HTMLElement | null = null
  let pages: HTMLElement[] = []
  let timer: number | undefined
  let layoutTime = 0
  let opened = 0

  function fill() {
    for (const [key, value] of Object.entries(options)) {
      const el = field(key)
      if (el.type === 'checkbox') el.checked = Boolean(value)
      else el.value = value === true ? '1' : value === false ? '' : String(value)
    }
    for (const el of numbers) if (el !== document.activeElement) el.value = field(el.dataset.for!).value
  }

  const read = () => pdfOptions({
    paper: field('paper').value,
    landscape: field('landscape').value !== '',
    margins: field('margins').value,
    fontSize: Number(field('fontSize').value),
    scale: Number(field('scale').value),
    keepTables: field('keepTables').checked,
    repeatHeaders: field('repeatHeaders').checked,
    keepCode: field('keepCode').checked,
    splitParagraphs: field('splitParagraphs').checked,
    chapterPages: field('chapterPages').checked,
    pageNumbers: field('pageNumbers').checked,
  })

  // ---- preview

  function fitPreview() {
    const { page } = pageGeometry(options)
    const zoom = Math.max(0.1, Math.min(1, (preview.clientWidth - 40) / page.width))
    // Set on each sheet: a custom property on the preview would restyle everything on all pages.
    for (const sheet of preview.children as HTMLCollectionOf<HTMLElement>) {
      sheet.style.width = `${page.width * zoom}px`
      sheet.style.height = `${page.height * zoom}px`
      ;(sheet.firstElementChild as HTMLElement).style.transform = `scale(${zoom})`
    }
  }

  function layOut() {
    clearTimeout(timer)
    timer = undefined
    if (!source) return
    const started = performance.now()
    pages = layOutPages(source, options, dialog)
    const position = preview.scrollTop / (preview.scrollHeight || 1)
    preview.replaceChildren(...pages.map((el) => {
      const sheet = document.createElement('div')
      sheet.className = 'pdf-sheet'
      sheet.inert = true
      sheet.append(el)
      return sheet
    }))
    fitPreview()
    preview.scrollTop = position * preview.scrollHeight
    count.textContent = `${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`
    layoutTime = performance.now() - started
  }

  function change(next: PdfOptions) {
    options = next
    fill()
    clearTimeout(timer)
    // Long documents take a moment, so wait until a slider rests.
    timer = window.setTimeout(layOut, Math.min(400, 30 + layoutTime))
  }

  new ResizeObserver(() => { if (dialog.open) fitPreview() }).observe(preview)

  // ---- controls

  form.addEventListener('input', (e) => {
    const target = e.target as HTMLInputElement
    if (target.dataset.for) {
      // A number that is still being typed ("1" on the way to "12") waits for `change`.
      if (!target.validity.valid || target.value === '') return
      field(target.dataset.for).value = target.value
    }
    change(read())
  })
  form.addEventListener('change', (e) => {
    const target = e.target as HTMLInputElement
    if (!target.dataset.for) return
    if (target.value !== '') field(target.dataset.for).value = target.value // clamps to the range
    target.value = field(target.dataset.for).value
    change(read())
  })
  form.addEventListener('keydown', (e) => {
    // Enter in a number field finishes the field, not the export.
    if (e.key !== 'Enter' || !(e.target as HTMLElement).dataset.for) return
    e.preventDefault()
    ;(e.target as HTMLElement).blur()
  })
  form.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).dataset.act
    if (act === 'close') dialog.close()
    else if (act === 'reset') change({ ...DEFAULT_PDF_OPTIONS })
  })
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close() })
  dialog.addEventListener('close', () => {
    clearTimeout(timer)
    timer = undefined
    source = null
    pages = []
    preview.replaceChildren()
    if (JSON.stringify(options) !== JSON.stringify(hooks.options())) hooks.save(options)
  })

  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    if (submit.disabled || !source) return
    submit.disabled = true
    try {
      const path = isMac ? await hooks.pickPath() : ''
      if (path === null || !dialog.open) return
      if (timer !== undefined) layOut()
      const printed = pages
      const { paper } = pageGeometry(options)
      dialog.close()
      await printPages(printed, paper, () => hooks.print(path, paper))
      if (isMac) hooks.done(path)
    } catch (err) {
      alert(`Could not export the PDF.\n\n${err}`)
    } finally {
      submit.disabled = !source
    }
  })

  return {
    open(editor: HTMLElement) {
      if (dialog.open) return
      options = hooks.options()
      fill()
      submit.disabled = true
      count.textContent = 'Preparing…'
      dialog.showModal()
      dialog.focus() // not the close button, which would react to Enter
      const run = ++opened
      void copyDocument(editor).then((copy) => {
        if (!dialog.open || run !== opened) return
        source = copy
        layOut()
        submit.disabled = false
        if (document.activeElement === dialog) submit.focus()
      }).catch((err) => { count.textContent = `Could not prepare the preview: ${err}` })
    },
  }
}

/** Shows only `pages` in print media while `print` runs. */
async function printPages(pages: HTMLElement[], paper: { width: number; height: number }, print: () => Promise<void>) {
  document.getElementById('pdf-print')?.remove()
  const root = document.createElement('div')
  root.id = 'pdf-print'
  const style = document.createElement('style')
  style.textContent = `@page { size: ${paper.width}pt ${paper.height}pt; margin: 0 }`
  root.append(style, ...pages)
  document.body.append(root)
  document.body.classList.add('pdf-printing')
  const clean = () => {
    root.remove()
    if (!document.getElementById('pdf-print')) document.body.classList.remove('pdf-printing')
  }
  // Without a direct export the print dialog stays open after `print` returns.
  if (!isMac) window.addEventListener('afterprint', clean, { once: true })
  try {
    await Promise.all([...root.querySelectorAll('img')].map((img) => img.decode().catch(() => {})))
    await print()
    if (isMac) clean()
  } catch (err) {
    clean()
    throw err
  }
}
