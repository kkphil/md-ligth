import assert from 'node:assert/strict'
import test from 'node:test'
import { localLinkPath } from '../src/paths.ts'

test('decodes relative and absolute links regardless of file type', () => {
  assert.equal(localLinkPath('../Material/%C3%9Cbung%201.pdf#page=2'), '../Material/Übung 1.pdf')
  assert.equal(localLinkPath('./Bild%20%231%3F.png'), './Bild #1?.png')
  assert.equal(localLinkPath('/Users/phil/Documents/Notes'), '/Users/phil/Documents/Notes')
  assert.equal(localLinkPath('C:\\Documents\\Notes.txt'), 'C:\\Documents\\Notes.txt')
  assert.equal(localLinkPath('./Discount%2520.md'), './Discount%20.md')
})

test('accepts only local file URLs and paths', () => {
  assert.equal(localLinkPath('file:///Users/phil/Übung%201.pdf'), '/Users/phil/Übung 1.pdf')
  assert.equal(localLinkPath('file://localhost/C:/Notes/test.txt'), 'C:/Notes/test.txt')
  for (const href of ['file://server/path', 'file:relative.txt', 'https://example.com/a.pdf', '//server/a.pdf',
    'mailto:hi@example.com', 'javascript:void(0)', '#section', './bad%00.pdf', './bad%QZ.pdf']) {
    assert.equal(localLinkPath(href), null, href)
  }
})
