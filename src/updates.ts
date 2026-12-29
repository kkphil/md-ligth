import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

interface UpdateStatus {
  version: string
  installedRevision: string | null
  checked: boolean
  checking: boolean
  latestVersion: string | null
  readyVersion: string | null
  downloading: boolean
}

export function createUpdatesPanel(panel: HTMLElement, closeSettings: () => void, autoUpdate: () => boolean) {
  panel.innerHTML = `
    <h3>Software Update</h3>
    <label class="check"><input type="checkbox" name="autoUpdate"> Automatically install updates on quit</label>
    <div class="update-installed"></div>
    <p class="update-status" role="status"></p>
    <pre class="update-error" hidden></pre>
    <div class="update-actions">
      <button type="button" data-update="check">Check for Updates</button>
      <button type="button" data-update="prepare" hidden>Download Update</button>
      <button type="button" data-update="install" hidden>Restart and Install</button>
    </div>
    <p class="hint">When enabled, md-light checks for updates at startup and downloads them in the background. The new version is available the next time you open the app after quitting.</p>`

  const installed = panel.querySelector<HTMLElement>('.update-installed')!
  const message = panel.querySelector<HTMLElement>('.update-status')!
  const error = panel.querySelector<HTMLElement>('.update-error')!
  const check = panel.querySelector<HTMLButtonElement>('[data-update=check]')!
  const prepare = panel.querySelector<HTMLButtonElement>('[data-update=prepare]')!
  const install = panel.querySelector<HTMLButtonElement>('[data-update=install]')!
  let status: UpdateStatus | undefined
  let busy: 'check' | 'prepare' | 'install' | null = null
  let timer: number | undefined

  function render() {
    const build = status?.installedRevision?.slice(0, 7)
    const latest = status?.latestVersion
    const ready = status?.readyVersion
    const checking = busy === 'check' || status?.checking
    const downloading = busy === 'prepare' || status?.downloading
    installed.textContent = status ? `Version ${status.version}${build ? ` · ${build}` : ''}` : ''
    check.disabled = Boolean(busy || checking || downloading)
    prepare.hidden = !latest || latest === ready
    prepare.disabled = Boolean(busy || checking || downloading)
    install.hidden = !ready
    install.disabled = Boolean(busy || checking || downloading)
    if (checking) message.textContent = 'Checking GitHub…'
    else if (downloading) message.textContent = 'Downloading and verifying the update…'
    else if (busy === 'install') message.textContent = 'Waiting for the editor to quit…'
    else if (ready) message.textContent = autoUpdate()
      ? `Version ${ready} will be installed when you quit md-light.`
      : `Version ${ready} is ready to install.`
    else if (latest) message.textContent = `Version ${latest} is available.`
    else if (status?.checked) message.textContent = 'You’re up to date.'
    else message.textContent = 'Check GitHub for the latest release.'

    clearTimeout(timer)
    if (!busy && (status?.checking || status?.downloading) && !panel.hidden && panel.closest('dialog')?.open) {
      timer = window.setTimeout(() => void refresh(), 1500)
    }
  }

  function showError(value: unknown) {
    error.textContent = String(value)
    error.hidden = false
  }

  async function refresh() {
    if (busy) return
    try { status = await invoke<UpdateStatus>('update_status') }
    catch (value) { showError(value) }
    render()
  }

  async function run(action: NonNullable<typeof busy>) {
    if (busy) return
    busy = action
    error.hidden = true
    render()
    try {
      if (action === 'install') {
        // Close the webview sheet so each document can show its native save dialog.
        await invoke('install_update')
        closeSettings()
      } else {
        status = await invoke<UpdateStatus>(action === 'check' ? 'check_update' : 'prepare_update')
      }
    } catch (value) {
      showError(value)
      if (action === 'prepare' && status) status.downloading = false
      if (action === 'check' && status) status.checked = false
    } finally {
      busy = null
      render()
    }
  }

  check.onclick = () => void run('check')
  prepare.onclick = () => void run('prepare')
  install.onclick = () => void run('install')
  void listen('update-status-changed', () => {
    if (!panel.hidden && panel.closest('dialog')?.open) void refresh()
  })
  return { refresh, render }
}
