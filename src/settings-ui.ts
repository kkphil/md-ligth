/** The Settings sheet (⌘,). Every change applies immediately and is saved for all windows. */
import { open } from '@tauri-apps/plugin-dialog'
import { isMac } from './platform'
import { DEFAULT_LECTURE_TEMPLATE, lectureNaming } from './lectures'
import { DEFAULT_REPLACEMENTS, type ImageAction, type Replacement, type Settings } from './settings'
import { createUpdatesPanel } from './updates'

const IMAGE_ACTIONS: [ImageAction, string][] = [
  ['none', 'No special operation'],
  ['current', 'Copy image to current folder (./)'],
  ['assets', 'Copy image to ./${filename}.assets folder'],
  ['custom', 'Copy image to custom folder'],
]

const html = String.raw

export function createSettingsDialog(getSettings: () => Settings, onChange: (s: Settings) => void) {
  const dialog = document.createElement('dialog')
  dialog.className = 'settings'
  dialog.innerHTML = html`
    <form method="dialog">
      <header>
        <h2>Settings</h2>
        <button value="close" class="close" title="Close (Esc)">✕</button>
      </header>

      <nav class="settings-nav" aria-label="Settings sections">
        <button type="button" data-section="general" aria-pressed="true">General</button>
        <button type="button" data-section="appearance" aria-pressed="false">Appearance</button>
        <button type="button" data-section="editor" aria-pressed="false">Editor</button>
        <button type="button" data-section="replacements" aria-pressed="false">Replacements</button>
        <button type="button" data-section="images" aria-pressed="false">Images</button>
        <button type="button" data-section="lectures" aria-pressed="false">Lectures</button>
        ${isMac ? '<button type="button" data-section="updates" aria-pressed="false">Updates</button>' : ''}
      </nav>

      <section data-panel="general">
        <h3>Documents</h3>
        <label class="row"><span>Open documents in</span>
          <select name="documentOpen">
            <option value="current">Current editor from the sidebar</option>
            <option value="window">New windows</option>
            ${isMac ? '<option value="tab">New tabs</option>' : ''}
          </select>
        </label>
        <p class="hint">An empty editor is reused. ⌘N creates a tab when tabs are selected.</p>
        <h3>Startup</h3>
        <label class="check"><input type="checkbox" name="restoreSession"> Reopen documents from the last session</label>
        <label class="row"><span>Default editor view</span>
          <select name="defaultMode">
            <option value="rich">Formatted Markdown</option>
            <option value="source">Markdown source</option>
          </select>
        </label>
        <p class="hint">Reopened documents keep their previous view and scroll position.</p>
      </section>

      <section data-panel="appearance" hidden>
        <h3>Appearance</h3>
        <label class="check"><input type="checkbox" name="inheritFolderColors"> Use folder colors for documents</label>
        <label class="row"><span>Theme</span>
          <select name="theme">
            <option value="system">Match system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <label class="row"><span>Font size</span>
          <span class="range"><input type="range" name="fontSize" min="12" max="24" step="1"><output data-value="fontSize"></output></span>
        </label>
        <label class="row"><span>Line spacing</span>
          <span class="range"><input type="range" name="lineSpacing" min="1.2" max="2.2" step="0.1"><output data-value="lineSpacing"></output></span>
        </label>
        <label class="row"><span>Line width</span>
          <select name="lineWidth">
            <option value="narrow">Narrow</option>
            <option value="normal">Normal</option>
            <option value="wide">Wide</option>
            <option value="full">Full window</option>
          </select>
        </label>
      </section>

      <section data-panel="editor" hidden>
        <h3>Editor</h3>
        <label class="check"><input type="checkbox" name="spellcheck"> Check spelling while typing</label>
        <label class="check"><input type="checkbox" name="autoSave"> Auto save (documents that already have a file)</label>
        <label class="row"><span>Auto-save delay</span>
          <select name="autoSaveDelay">
            <option value="1000">1 second</option><option value="1500">1.5 seconds</option>
            <option value="3000">3 seconds</option><option value="5000">5 seconds</option><option value="10000">10 seconds</option>
          </select>
        </label>
        <label class="check"><input type="checkbox" name="cleanPdfPaste"> Join wrapped lines in pasted text</label>
        <p class="hint">Useful for text copied from PDFs. ⌥⌘V keeps the original line breaks.</p>
      </section>

      <section data-panel="replacements" hidden>
        <h3>Text Replacements <small>after typing a space</small></h3>
        <div class="repl">
          <div class="repl-head"><span>Type</span><span>Replace with</span><span></span></div>
          <div class="repl-rows"></div>
        </div>
        <div class="repl-actions">
          <button type="button" data-act="repl-add">+ Add</button>
          <button type="button" data-act="repl-reset">Restore Defaults</button>
        </div>
        <p class="hint">Not applied in code or formulas. Press Backspace right after a replacement to undo it.</p>
      </section>

      <section data-panel="images" hidden>
        <h3>Images <small>When Insert…</small></h3>
        <select name="imageAction" class="wide">
          ${IMAGE_ACTIONS.map(([v, l]) => `<option value="${v}">${l.replace('$', '&#36;')}</option>`).join('')}
        </select>
        <div class="folder">
          <input type="text" name="imageFolder" spellcheck="false" placeholder="./_assets">
          <button type="button" data-act="browse" title="Choose folder…">📁</button>
          <button type="button" data-act="clear" title="Reset">✕</button>
        </div>
        <p class="hint">Please specify a relative path to the current folder which begins with <code>./</code> or <code>../</code>, or an absolute folder path. <code>&#36;{filename}</code> stands for the current file name. A <code>typora-copy-images-to:</code> entry in the front matter takes precedence.</p>
        <label class="check"><input type="checkbox" name="imageApplyLocal"> Apply above rules to local images</label>
        <label class="check"><input type="checkbox" name="imageApplyOnline"> Apply above rules to online images</label>
        <label class="check"><input type="checkbox" name="imageRelative"> Use relative path if possible</label>
      </section>
      <section data-panel="lectures" hidden>
        <h3>Today’s Lecture</h3>
        <div class="lecture-fields">
          <label>File name template<input type="text" name="lectureTemplate" spellcheck="false" autocomplete="off" autocorrect="off"></label>
          <p class="hint">Use <code>{YYYY}</code>, <code>{YY}</code>, <code>{MM}</code>, <code>{DD}</code> and <code>{course}</code> for the folder name.</p>
          <label>Match an existing note <small>Optional regex</small><input type="text" name="lectureRegex" spellcheck="false" autocomplete="off" autocorrect="off" placeholder="VL_{YY}_{MM}_{DD}(?:_.*)?\.md"></label>
          <p class="hint">Include the date placeholders to find alternate names for today. If there is no match, the template is used.</p>
          <p class="lecture-preview" role="status"></p>
          <button type="button" data-act="lecture-reset">Restore Defaults</button>
        </div>
      </section>
      ${isMac ? '<section data-panel="updates" hidden></section>' : ''}
    </form>`
  document.body.append(dialog)

  const form = dialog.querySelector('form')!
  const field = <T extends HTMLElement>(name: string) => form.elements.namedItem(name) as T
  const fontSizeOutput = form.querySelector('[data-value=fontSize]')!
  const lineSpacingOutput = form.querySelector('[data-value=lineSpacing]')!
  const folderRow = form.querySelector<HTMLDivElement>('.folder')!
  const replRows = form.querySelector<HTMLDivElement>('.repl-rows')!
  const lectureTemplate = field<HTMLInputElement>('lectureTemplate')
  const lectureRegex = field<HTMLInputElement>('lectureRegex')
  const lecturePreview = form.querySelector<HTMLParagraphElement>('.lecture-preview')!
  const updatePanel = form.querySelector<HTMLElement>('[data-panel=updates]')
  const updates = updatePanel ? createUpdatesPanel(updatePanel, () => dialog.close(), () => getSettings().autoUpdate) : null
  let lectureDraft = false

  function previewLecture(save = false) {
    const naming = { lectureTemplate: lectureTemplate.value.trim(), lectureRegex: lectureRegex.value.trim() }
    try {
      const { filename } = lectureNaming(naming, 'Course')
      lecturePreview.textContent = `Preview · ${filename}`
      lecturePreview.classList.remove('error')
      if (save) {
        lectureDraft = false
        const current = getSettings()
        if (current.lectureTemplate !== naming.lectureTemplate || current.lectureRegex !== naming.lectureRegex) {
          onChange({ ...current, ...naming })
        }
      }
    } catch (error) {
      lecturePreview.textContent = error instanceof Error ? error.message : String(error)
      lecturePreview.classList.add('error')
    }
  }

  const sections = Array.from(form.querySelectorAll<HTMLButtonElement>('[data-section]'))
  const panels = Array.from(form.querySelectorAll<HTMLElement>('[data-panel]'))
  for (const button of sections) button.addEventListener('click', () => {
    for (const item of sections) item.setAttribute('aria-pressed', String(item === button))
    for (const panel of panels) panel.hidden = panel.dataset.panel !== button.dataset.section
    dialog.scrollTop = 0
    if (button.dataset.section === 'updates') void updates?.refresh()
  })

  // ---- text replacements: rows of two inputs, read back in `read()`
  const replRow = (r: Replacement = { from: '', to: '' }) => {
    const row = document.createElement('div')
    row.className = 'repl-row'
    row.innerHTML = `<input class="repl-from" spellcheck="false" autocomplete="off" placeholder="!=">
      <input class="repl-to" spellcheck="false" autocomplete="off" placeholder="≠">
      <button type="button" data-act="repl-remove" title="Remove">✕</button>`
    row.querySelector<HTMLInputElement>('.repl-from')!.value = r.from
    row.querySelector<HTMLInputElement>('.repl-to')!.value = r.to
    return row
  }
  const readReplacements = (): Replacement[] => {
    const seen = new Set<string>()
    return [...replRows.querySelectorAll('.repl-row')].flatMap((row) => {
      const from = row.querySelector<HTMLInputElement>('.repl-from')!.value.trim()
      const to = row.querySelector<HTMLInputElement>('.repl-to')!.value.trim()
      if (!from || !to || /\s/.test(from) || seen.has(from)) return []
      seen.add(from)
      return [{ from, to }]
    })
  }
  const sameReplacements = (a: Replacement[], b: Replacement[]) =>
    a.length === b.length && a.every((r, i) => r.from === b[i].from && r.to === b[i].to)
  const fillReplacements = (list: Replacement[]) => {
    // Re-rendering while the user edits a row would steal the focus.
    if (sameReplacements(readReplacements(), list)) return
    replRows.replaceChildren(...list.map(replRow))
  }

  const fill = (s: Settings) => {
    for (const [key, value] of Object.entries(s)) {
      const el = field<HTMLInputElement>(key)
      if (!el) continue
      if (lectureDraft && (el === lectureTemplate || el === lectureRegex)) continue
      if (el.type === 'checkbox') el.checked = Boolean(value)
      else el.value = String(value)
    }
    fontSizeOutput.textContent = `${s.fontSize}px`
    lineSpacingOutput.textContent = s.lineSpacing.toFixed(1)
    field<HTMLSelectElement>('autoSaveDelay').disabled = !s.autoSave
    folderRow.hidden = s.imageAction !== 'custom'
    fillReplacements(s.replacements)
    previewLecture()
  }

  const read = (): Settings => ({
    ...getSettings(),
    theme: field<HTMLSelectElement>('theme').value as Settings['theme'],
    inheritFolderColors: field<HTMLInputElement>('inheritFolderColors').checked,
    fontSize: Number(field<HTMLInputElement>('fontSize').value),
    lineSpacing: Number(field<HTMLInputElement>('lineSpacing').value),
    lineWidth: field<HTMLSelectElement>('lineWidth').value as Settings['lineWidth'],
    restoreSession: field<HTMLInputElement>('restoreSession').checked,
    documentOpen: field<HTMLSelectElement>('documentOpen').value as Settings['documentOpen'],
    defaultMode: field<HTMLSelectElement>('defaultMode').value as Settings['defaultMode'],
    spellcheck: field<HTMLInputElement>('spellcheck').checked,
    autoUpdate: field<HTMLInputElement>('autoUpdate')?.checked ?? getSettings().autoUpdate,
    autoSave: field<HTMLInputElement>('autoSave').checked,
    autoSaveDelay: Number(field<HTMLSelectElement>('autoSaveDelay').value),
    cleanPdfPaste: field<HTMLInputElement>('cleanPdfPaste').checked,
    imageAction: field<HTMLSelectElement>('imageAction').value as ImageAction,
    imageFolder: field<HTMLInputElement>('imageFolder').value.trim(),
    imageApplyLocal: field<HTMLInputElement>('imageApplyLocal').checked,
    imageApplyOnline: field<HTMLInputElement>('imageApplyOnline').checked,
    imageRelative: field<HTMLInputElement>('imageRelative').checked,
    replacements: readReplacements(),
  })

  const commit = () => {
    const next = read()
    fill(next)
    if (JSON.stringify(next) !== JSON.stringify(getSettings())) onChange(next)
  }
  form.addEventListener('input', (e) => {
    // Don't save half-typed folder paths or replacements on every keystroke (they save on change).
    const target = e.target as HTMLElement
    if (target === lectureTemplate || target === lectureRegex) {
      lectureDraft = true
      previewLecture()
      return
    }
    if (target.getAttribute('name') === 'imageFolder' || target.closest('.repl-rows')) return
    commit()
  })
  // Enter in a text field would submit (and close) the dialog: finish the field instead.
  form.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement
    if (e.key !== 'Enter' || target.tagName !== 'INPUT' || (target as HTMLInputElement).type !== 'text' && !target.closest('.repl-rows')) return
    e.preventDefault()
    target.blur()
  })
  form.addEventListener('change', (event) => {
    if (event.target === lectureTemplate || event.target === lectureRegex) previewLecture(true)
    else commit()
  })

  form.addEventListener('click', async (e) => {
    const act = (e.target as HTMLElement).dataset.act
    if (act === 'repl-add') {
      const row = replRow()
      replRows.append(row)
      row.querySelector('input')!.focus()
    } else if (act === 'repl-remove') {
      ;(e.target as HTMLElement).closest('.repl-row')!.remove()
      commit()
    } else if (act === 'repl-reset') {
      replRows.replaceChildren(...DEFAULT_REPLACEMENTS.map(replRow))
      commit()
    } else if (act === 'lecture-reset') {
      lectureTemplate.value = DEFAULT_LECTURE_TEMPLATE
      lectureRegex.value = ''
      previewLecture(true)
    } else if (act === 'clear') {
      field<HTMLInputElement>('imageFolder').value = './_assets'
      commit()
    } else if (act === 'browse') {
      const dir = await open({ directory: true, multiple: false })
      if (typeof dir === 'string') {
        field<HTMLInputElement>('imageFolder').value = dir
        commit()
      }
    }
  })
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close() })

  return {
    open() {
      if (!dialog.open) lectureDraft = false
      fill(getSettings())
      if (!dialog.open) dialog.showModal()
      if (updatePanel && !updatePanel.hidden) void updates?.refresh()
    },
    /** Another window changed the settings. */
    refresh() {
      if (!dialog.open) return
      fill(getSettings())
      if (updatePanel && !updatePanel.hidden) updates?.render()
    },
  }
}
