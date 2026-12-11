import test from 'node:test'
import assert from 'node:assert/strict'
import { inlineRuns, parseBlocks, generateDescriptorPdf } from '../src/components/descriptorPdf.js'

test('inline runs: bold and superscript', () => {
  assert.deepEqual(inlineRuns('A **b** c^1,2^'), [{ text: 'A ' }, { text: 'b', bold: true }, { text: ' c' }, { text: '1,2', sup: true }])
})

test('blocks: headings, lists, tables, code, hard breaks', () => {
  const md = '*Title: x | version: 1*\n\n# DATA DESCRIPTOR\n\n## SUMMARY\n\nfirst line\nsecond line\n\n1. one\n2. two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\ntree\n```\n\nx\\\ny\n'
  const kinds = parseBlocks(md).map(b => b.kind)
  assert.deepEqual(kinds, ['meta', 'h1', 'h2', 'p', 'li', 'li', 'table', 'code', 'p', 'p'])
  assert.equal(parseBlocks(md)[3].text, 'first line second line')
})

test('a PDF is made from a data descriptor, with a figure and a table', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const blob = generateDescriptorPdf({
    dd: { title: 'Test', summary: 'S '.repeat(900), methods: 'M', usageNotes: 'U', authors: [{ name: 'Ann Lee', affiliationNumbers: '1', corresponding: true }], affiliations_list: [{ number: 1, text: 'Univ' }],
      dataRecordsFormats: [{ format: 'tiff', extension: '.tif', software: 'x' }], dataRecordsTree: 'a/\n  b.tif' },
    figures: [{ kind: 'figure', placement: 'summary', caption: 'A figure', image: { type: 'png', dataUrl: 'data:image/png;base64,' + png } },
      { kind: 'table', placement: 'methods', caption: 'A table', rows: [['h1', 'h2'], ['1', '2']] }],
  })
  const bytes = Buffer.from(await blob.arrayBuffer())
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-')
  assert.ok(bytes.length > 2000)
  assert.ok((bytes.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length >= 2, 'several pages')
})
