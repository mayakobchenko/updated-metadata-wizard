// The data descriptor as a PDF, written from the same Markdown that fills the official Word template
// (ddMarkdownWriter). It is a plain, readable rendition (headings, paragraphs, lists, tables, figures with captions),
// not a copy of the Word layout: the Word file stays the document to edit. Characters outside the Latin-1 set that the
// PDF's built-in font has (for example Greek letters) are replaced by "?".
import { jsPDF } from 'jspdf'
import { buildDescriptorMarkdown } from './ddMarkdownWriter.js'

const MARGIN = 20
const BODY = 10.5
const LINE = 5.2

// "Name^1,2*^ and **bold** text" -> [{ text, bold, sup }, ...]
export function inlineRuns(text) {
  const runs = []
  const re = /\*\*(.+?)\*\*|\^(.+?)\^/g
  let last = 0, m
  while ((m = re.exec(text))) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index) })
    if (m[1] !== undefined) runs.push({ text: m[1], bold: true })
    else runs.push({ text: m[2], sup: true })
    last = re.lastIndex
  }
  if (last < text.length) runs.push({ text: text.slice(last) })
  return runs.map(r => ({ ...r, text: r.text.replace(/\*(.+?)\*/g, '$1').replace(/\\([|*_\\])/g, '$1').replace(/<br>/g, ' ') }))
}

// Markdown -> blocks: { kind: 'h1'|'h2'|'h3'|'p'|'li'|'code'|'table'|'image'|'meta', ... }
export function parseBlocks(markdown) {
  const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n')
  const blocks = []
  let para = null
  const flush = () => { if (para) { blocks.push({ kind: 'p', text: para.join(' ') }); para = null } }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^```/.test(line)) {
      flush()
      const code = []
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i])
      blocks.push({ kind: 'code', lines: code })
      continue
    }
    if (!line.trim()) { flush(); continue }
    let m
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { flush(); blocks.push({ kind: `h${m[1].length}`, text: m[2] }); continue }
    if (/^\*Title:/.test(line)) { flush(); blocks.push({ kind: 'meta', text: line.replace(/^\*|\*$/g, '') }); continue }
    if ((m = line.match(/^!\[(.*)\]\((.+)\)\s*$/))) { flush(); blocks.push({ kind: 'image', caption: m[1], name: m[2] }); continue }
    if (/^\|/.test(line)) {
      flush()
      const rows = []
      for (; i < lines.length && /^\|/.test(lines[i]); i++) {
        if (/^\|[\s:|-]+\|?\s*$/.test(lines[i])) continue
        rows.push(lines[i].trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|').replace(/<br>/g, '\n')))
      }
      i--
      blocks.push({ kind: 'table', rows })
      continue
    }
    if (/^\d+[.)]\s/.test(line)) { flush(); blocks.push({ kind: 'li', text: line }); continue }
    const hard = /\\\s*$/.test(line)
    para = para || []
    para.push(line.replace(/\\\s*$/, ''))
    if (hard) { blocks.push({ kind: 'p', text: para.join(' ') }); para = null }
  }
  flush()
  return blocks
}

const latin1 = (t) => String(t).replace(/[^\x00-\xFF†•–—‘’“”]/g, '?')

export function generateDescriptorPdf({ dd = {}, fullData = {}, figures = [] }) {
  const { markdown, images } = buildDescriptorMarkdown({ dd, fullData, figures })
  const imageByName = new Map(images.map(i => [i.name, i.base64]))
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const maxW = W - MARGIN * 2
  let y = MARGIN
  let running = ''

  const need = (h) => { if (y + h > H - MARGIN) { doc.addPage(); y = MARGIN } }

  // words with their style, wrapped to the width; returns the number of lines drawn
  const drawRuns = (text, { x = MARGIN, width = maxW, size = BODY, bold = false, color = [30, 30, 30], gap = 0, spaceEm = 0.278 } = {}) => {
    const words = []
    for (const r of inlineRuns(latin1(text))) {
      for (const part of r.text.split(/(\s+)/)) if (part !== '') words.push({ text: part, bold: bold || r.bold, sup: r.sup })
    }
    const widthOf = (w) => {
      if (/^\s+$/.test(w.text)) return (w.sup ? size * 0.65 : size) * spaceEm * 0.3528 * w.text.length   // Helvetica space: 278/1000 em
      doc.setFont('helvetica', w.bold ? 'bold' : 'normal'); doc.setFontSize(w.sup ? size * 0.65 : size)
      return doc.getTextWidth(w.text)
    }
    let cx = x, lines = 1
    need(LINE)
    doc.setTextColor(...color)
    for (const w of words) {
      const ww = widthOf(w)
      const space = /^\s+$/.test(w.text)
      if (!space && cx + ww > x + width && cx > x) { y += LINE; need(LINE); cx = x; lines++ }
      if (space && cx === x) continue
      if (!space) {
        doc.setFont('helvetica', w.bold ? 'bold' : 'normal'); doc.setFontSize(w.sup ? size * 0.65 : size)
        doc.text(w.text, cx, w.sup ? y - 1.4 : y)
      }
      cx += ww
    }
    y += LINE + gap
    return lines
  }

  for (const b of parseBlocks(markdown)) {
    if (b.kind === 'meta') { running = latin1(b.text); continue }
    if (b.kind === 'h1') { need(18); y += 2; drawRuns(b.text, { size: 18, bold: true, gap: 3, spaceEm: 0.6 }); continue }
    if (b.kind === 'h2') { need(16); y += 3; drawRuns(b.text, { size: 13, bold: true, color: [0, 130, 60], gap: 1.5, spaceEm: 0.6 }); continue }
    if (b.kind === 'h3') { need(12); y += 1.5; drawRuns(b.text, { size: 11, bold: true, gap: 1 }); continue }
    if (b.kind === 'p') { drawRuns(b.text, { gap: 1.8 }); continue }
    if (b.kind === 'li') {
      const m = b.text.match(/^(\d+[.)])\s+(.*)$/)
      need(LINE)
      doc.setFont('helvetica', 'normal'); doc.setFontSize(BODY); doc.setTextColor(30, 30, 30)
      doc.text(m[1], MARGIN, y)
      drawRuns(m[2], { x: MARGIN + 8, width: maxW - 8, gap: 0.8 })
      continue
    }
    if (b.kind === 'code') {
      doc.setFont('courier', 'normal'); doc.setFontSize(8.5); doc.setTextColor(40, 40, 40)
      for (const l of b.lines) {
        need(4.2)
        doc.text(latin1(l.replace(/\t/g, '  ')).slice(0, 110), MARGIN, y)
        y += 4.2
      }
      y += 2
      continue
    }
    if (b.kind === 'table') {
      const cols = Math.max(...b.rows.map(r => r.length), 1)
      const cw = maxW / cols
      b.rows.forEach((row, ri) => {
        doc.setFont('helvetica', ri === 0 ? 'bold' : 'normal'); doc.setFontSize(9)
        const cells = Array.from({ length: cols }, (_, ci) => doc.splitTextToSize(latin1(String(row[ci] ?? '').replace(/\*\*/g, '')), cw - 3))
        const h = Math.max(...cells.map(c => c.length)) * 4.2 + 2
        need(h)
        if (ri === 0) { doc.setFillColor(230, 245, 236); doc.rect(MARGIN, y - 3.6, maxW, h, 'F') }
        doc.setTextColor(30, 30, 30)
        cells.forEach((c, ci) => doc.text(c, MARGIN + ci * cw + 1.5, y))
        doc.setDrawColor(210, 210, 210); doc.line(MARGIN, y - 3.6 + h, MARGIN + maxW, y - 3.6 + h)
        y += h
      })
      y += 3
      continue
    }
    if (b.kind === 'image') {
      const base64 = imageByName.get(b.name)
      if (base64) {
        try {
          const type = /\.png$/i.test(b.name) ? 'PNG' : 'JPEG'
          const props = doc.getImageProperties(`data:image/${type === 'PNG' ? 'png' : 'jpeg'};base64,${base64}`)
          let w = Math.min(maxW, props.width * 0.2645), h = w * props.height / props.width      // 96 dpi at most
          const maxH = H - MARGIN * 2 - 20
          if (h > maxH) { h = maxH; w = h * props.width / props.height }
          need(h + 12)
          doc.addImage(`data:image/${type === 'PNG' ? 'png' : 'jpeg'};base64,${base64}`, type, MARGIN, y - 3, w, h)
          y += h + 2
        } catch { /* a picture that cannot be read is left out; its caption stays */ }
      }
      drawRuns(b.caption, { size: 9.5, gap: 3 })
    }
  }

  // running header and page numbers
  const pages = doc.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(120, 120, 120)
    if (running) doc.text(running.slice(0, 120), MARGIN, 10)
    doc.text(`${p} / ${pages}`, W - MARGIN, H - 8, { align: 'right' })
  }
  return doc.output('blob')
}
