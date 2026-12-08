import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { defaultTreeAdapter, parseFragment } from 'parse5'

const script = readFileSync(new URL('../quicklook/build/resources/render.js', import.meta.url), 'utf8')
const context = {}
runInNewContext(script, context)

function render(markdown) {
  const resolved = []
  context.mdlResolveImage = (source) => {
    resolved.push(source)
    return 'cid:fixture'
  }
  const fragment = parseFragment(context.mdlRender(markdown))
  const elements = []
  const visit = (node) => {
    if (defaultTreeAdapter.isElementNode(node)) elements.push(node)
    node.childNodes?.forEach(visit)
  }
  visit(fragment)
  const tags = (name) => elements.filter((element) => element.tagName === name)
  const warnings = elements
    .filter((element) => element.attrs.some(({ name, value }) => name === 'class' && value === 'html-preview-warning'))
    .map((element) => element.childNodes[0].value)
  return { tags, warnings, resolved }
}

test('renders inline tags around Markdown, while HTML code examples stay code', () => {
  const { tags, warnings } = render('Before <sup>**two**</sup> after.\n\n```html\n<script>Example</script>\n```')
  assert.equal(tags('sup')[0].childNodes[0].tagName, 'strong')
  assert.equal(tags('script').length, 0)
  assert.equal(tags('code').length, 1)
  assert.deepEqual(warnings, [])
})

test('renders tables and collapsible Markdown sections', () => {
  const { tags, warnings } = render([
    '<details open>', '<summary>More</summary>', '', '**Details**', '', '</details>', '',
    '<table><tr><th scope="col">Header</th></tr><tr><td colspan="2">Cell</td></tr></table>',
  ].join('\n'))
  assert.equal(tags('details')[0].attrs[0].name, 'open')
  assert.equal(tags('details')[0].childNodes.find((node) => node.tagName === 'p').childNodes[0].tagName, 'strong')
  assert.equal(tags('th')[0].attrs[0].value, 'col')
  assert.equal(tags('td')[0].attrs[0].value, '2')
  assert.deepEqual(warnings, [])
})

test('renders option and optgroup inside select and removes form association', () => {
  const { tags, warnings } = render('<select form="other"><optgroup label="Choice"><option selected>Text</option></optgroup></select>')
  assert.deepEqual(tags('select')[0].attrs, [])
  assert.deepEqual(tags('option')[0].attrs, [{ name: 'selected', value: '' }])
  assert.match(warnings[0], /<select form>/)
  assert.equal(render('Text <option>Loose</option>').tags('option').length, 0)
})

test('retains allowed attributes while reporting removed attributes and unsafe URLs', () => {
  const { tags, warnings } = render([
    'Text <span title="tip" id="app" onclick="noop()" style="color:red">kept</span>',
    '<a href="jav&#x61;script:void(0)">blocked</a>',
    '<a href="https://example.com/ok" ping="https://example.com/p">safe</a>',
    '<a href="//example.com">relative host</a>',
  ].join(' '))
  assert.equal(tags('span').find((span) => span.attrs.some(({ name }) => name === 'title')).attrs.length, 1)
  assert.deepEqual(tags('a').map((a) => a.attrs), [[], [{ name: 'href', value: 'https://example.com/ok' }], []])
  for (const removed of ['<span onclick>', '<span style>', '<span id>', '<a href>', '<a ping>']) {
    assert.ok(warnings.some((warning) => warning.includes(removed)), removed)
  }
})

test('drops active, foreign-namespace and ignored document markup', () => {
  const { tags, warnings } = render([
    '<script>Example</script>', '', '<iframe src="https://example.com"></iframe>', '',
    '<svg><title>SVG</title></svg>', '', '<html><body>Text</body></html>', '',
    '<strong title="first" title="second">Text</strong>',
  ].join('\n'))
  for (const blocked of ['script', 'iframe', 'svg', 'html', 'body']) assert.equal(tags(blocked).length, 0)
  assert.ok(warnings.some((warning) => warning.includes('<svg>')))
  assert.ok(warnings.some((warning) => warning.includes('unsupported markup')))
  assert.ok(warnings.some((warning) => warning.includes('duplicate attribute')))
})

test('raw HTML images allow embedded and document-relative raster images', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5awAAAAASUVORK5CYII='
  const { tags, warnings, resolved } = render([
    `<img src="${png}" alt="embedded" width="100">`, '',
    '<img src="local.png" alt="local">', '',
    '<img src="https://example.com/photo.png" alt="external">', '',
    '<img src="data:image/svg+xml;base64,YQ==" alt="vector">', '',
    '<img src="data:image/png;base64,YQ==" alt="wrong signature">', '',
    '![Markdown image](ordinary.png)',
  ].join('\n'))
  assert.deepEqual(resolved, ['local.png', 'ordinary.png'])
  assert.deepEqual(tags('img').map((image) => image.attrs.find(({ name }) => name === 'src').value), [png, 'cid:fixture', 'cid:fixture'])
  assert.equal(warnings.filter((warning) => warning.includes('<img src>')).length, 3)
})

test('recovers standalone image tags with extra whitespace and preserves image zoom', () => {
  for (const tag of ['<img', '< img']) {
    const source = `${tag} src="assets/photo.png" alt="Photo"\n\n  style="zoom: 50%;" />`
    const { tags, warnings, resolved } = render(`Before\n\n${source}\n\nAfter\n\n\`\`\`html\n${source}\n\`\`\``)
    assert.deepEqual(resolved, ['assets/photo.png'])
    assert.deepEqual(warnings, [])
    assert.equal(tags('img').length, 1)
    assert.equal(tags('img')[0].attrs.find(({ name }) => name === 'style').value, 'zoom: 50%;')
    assert.equal(tags('code').length, 1)
  }
})

test('preserves image dimensions in Typora HTML and resolves escaped relative paths', () => {
  const path = './assets/Skizze%20mit%20Leerzeichen.png'
  const { tags, warnings, resolved } = render([
    `<img src="${path}" width="200px" height="100" />`,
    `<img src="${path}" style="width: 80px; height: 40px;" />`,
  ].join('\n\n'))
  assert.deepEqual(resolved, [path, path])
  assert.deepEqual(warnings, [])
  const attr = (index, name) => tags('img')[index].attrs.find((entry) => entry.name === name).value
  assert.equal(attr(0, 'width'), '200')
  assert.equal(attr(0, 'height'), '100')
  assert.equal(attr(1, 'style'), 'width: 80px; height: 40px;')
})

test('raw image paths cannot escape the document directory or request remote resources', () => {
  const { tags, warnings, resolved } = render([
    ...['../private.png', '%2e%2e/private.png', '/absolute.png', ' //example.com/remote.png', 'file:///local.png', 'assets/vector.svg'].map(
      (src) => `<img src="${src}" alt="Blocked">`,
    ),
    '<img src="assets/photo.png" style="zoom: 50%; background: url(https://example.com/p.png)">',
  ].join('\n\n'))
  assert.deepEqual(resolved, ['assets/photo.png'])
  assert.equal(tags('img').length, 1)
  assert.ok(!tags('img')[0].attrs.some(({ name }) => name === 'style'))
  assert.ok(warnings.some((warning) => warning.includes('<img style>')))
})
