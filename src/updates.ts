import { invoke } from '@tauri-apps/api/core'

interface UpdateStatus {
  version: string
  installedRevision: string | null
  latestRevision: string | null
  readyRevision: string | null
  building: boolean
}

export function createUpdatesPanel(panel: HTMLElement, closeSettings: () => void) {
  panel.innerHTML = `
    <h3>Software Update</h3>
    <div class="update-installed"></div>
    <p class="update-status" role="status"></p>
    <pre class="update-error" hidden></pre>
    <div class="update-actions">
      <button type="button" data-update="check">Check for Updates</button>
      <button type="button" data-update="prepare" hidden>Build Update</button>
      <button type="button" data-update="install" hidden>Restart and Install</button>
    </div>
    <p class="hint">Updates are built from the project’s GitHub repository. The build can take a few minutes and runs while you edit.</p>`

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
    const latest = status?.latestRevision
    const ready = status?.readyRevision
    const building = busy === 'prepare' || status?.building
    installed.textContent = status ? `Version ${status.version}${build ? ` · ${build}` : ''}` : ''
    check.disabled = Boolean(busy || building)
    prepare.hidden = !latest || latest === status?.installedRevision || latest === ready
    prepare.disabled = Boolean(busy || building)
    install.hidden = !ready
    install.disabled = Boolean(busy || building)
    if (busy === 'check') message.textContent = 'Checking GitHub…'
    else if (building) message.textContent = 'Building the update…'
    else if (busy === 'install') message.textContent = 'Waiting for the editor to quit…'
    else if (ready) message.textContent = `Build ${ready.slice(0, 7)} is ready to install.`
    else if (latest && latest === status?.installedRevision) message.textContent = 'You’re up to date.'
    else if (latest) message.textContent = `Build ${latest.slice(0, 7)} is available on GitHub.`
    else message.textContent = 'Check GitHub for the latest build.'

    clearTimeout(timer)
    if (!busy && status?.building && !panel.hidden && panel.closest('dialog')?.open) {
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
      if (action === 'prepare' && status) status.building = false
    } finally {
      busy = null
      render()
    }
  }

  check.onclick = () => void run('check')
  prepare.onclick = () => void run('prepare')
  install.onclick = () => void run('install')
  return { refresh }
}
