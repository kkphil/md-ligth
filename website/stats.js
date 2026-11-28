// md-light download stats: reads the download counters of md-light.dmg from the
// GitHub Releases API (public, no token needed, 60 requests per hour per visitor).
(() => {
  const REPO = 'kkphil/md-ligth'
  const ASSET = /\.dmg$/i

  const $ = (id) => document.getElementById(id)
  const fmt = new Intl.NumberFormat('en-US')
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

  function showState(text) {
    $('state').textContent = text
    $('state').hidden = false
  }

  function render(releases) {
    const rows = releases
      .filter((r) => !r.draft)
      .map((r) => ({
        tag: r.tag_name,
        url: r.html_url,
        date: new Date(r.published_at || r.created_at),
        downloads: r.assets.filter((a) => ASSET.test(a.name)).reduce((n, a) => n + a.download_count, 0),
      }))
      .sort((a, b) => b.date - a.date)

    if (!rows.length) {
      showState('No release yet. Push a version tag (git tag v0.1.0 && git push origin v0.1.0) and the first DMG shows up here.')
      return
    }

    const total = rows.reduce((n, r) => n + r.downloads, 0)
    const first = rows[rows.length - 1].date
    const days = Math.max(1, Math.round((Date.now() - first) / 86400000))
    const max = Math.max(1, ...rows.map((r) => r.downloads))

    $('total').textContent = fmt.format(total)
    $('latest').textContent = fmt.format(rows[0].downloads)
    $('latest-note').textContent = `${rows[0].tag} · since ${day.format(rows[0].date)}`
    $('per-day').textContent = (total / days).toFixed(total / days < 10 ? 1 : 0)
    $('per-day-note').textContent = `average over ${fmt.format(days)} day${days === 1 ? '' : 's'}`

    const tbody = $('releases').tBodies[0]
    tbody.replaceChildren(...rows.map((r, i) => {
      const tr = document.createElement('tr')
      const pct = (r.downloads / max) * 100
      tr.innerHTML = `
        <td class="ver"><a></a>${i === 0 ? '<span class="tag-latest">latest</span>' : ''}</td>
        <td class="date"></td>
        <td class="barcell"><div class="bar${i === 0 ? ' latest' : ''}"></div></td>
        <td class="num"></td>`
      const link = tr.querySelector('a')
      link.href = r.url
      link.textContent = r.tag
      tr.querySelector('.date').textContent = day.format(r.date)
      tr.querySelector('.bar').style.width = `${pct}%`
      tr.querySelector('.num').textContent = fmt.format(r.downloads)
      tr.title = `${r.tag}: ${fmt.format(r.downloads)} downloads`
      return tr
    }))
    $('releases').hidden = false
    $('state').hidden = true
    $('updated').textContent = `Updated ${new Date().toLocaleString('en-GB')} · source: api.github.com/repos/${REPO}/releases`
  }

  async function load() {
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
        headers: { Accept: 'application/vnd.github+json' },
      })
      if (res.status === 403 || res.status === 429) {
        showState('GitHub’s hourly limit for this network is reached. Try again in a few minutes.')
        return
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      render(await res.json())
    } catch (err) {
      showState(`Could not reach GitHub (${err.message}). Check your connection and reload.`)
    }
  }

  load()
})()
