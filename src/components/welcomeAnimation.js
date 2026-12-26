// The animation of the welcome screen. Three layers on one canvas, all in the EBRAINS colours:
//   1. slow ribbons of light (the EBRAINS gradient) that flow across the background,
//   2. a faint network of nodes laid out like a brain seen from the side; signals travel along its connections,
//   3. small metadata cards (Dataset version, Subject, Tissue sample, Protocol ...) that fly in beside the login card and
//      link up into a graph, with the openMINDS name of each link. That is what the wizard does: answers become a graph.
// Plain canvas, no library. With "reduced motion" one still picture is drawn and nothing moves.

const GREEN = '0, 201, 89'     // --ebrains-color-medium
const LIME = '156, 225, 66'    // --ebrains-color-light
const TEAL = '0, 165, 149'     // --ebrains-color-dark
const INK = '7, 20, 13'
const MONO = '"IBM Plex Mono", "Courier New", monospace'
const SANS = 'Inter, "IBM Plex Sans", Helvetica, Arial, sans-serif'

const TYPES = {
  dataset: { label: 'DATASET VERSION', color: TEAL },
  subject: { label: 'SUBJECT', color: GREEN },
  state: { label: 'SUBJECT STATE', color: LIME },
  tissue: { label: 'TISSUE SAMPLE', color: GREEN },
  tstate: { label: 'TISSUE SAMPLE STATE', color: LIME },
  protocol: { label: 'PROTOCOL', color: TEAL },
  person: { label: 'PERSON', color: LIME },
}

// A scene is a small tree of cards: [type, value, parent index, link name, column, row]
export const SCENES = [
  [['dataset', 'v1.0', -1, '', 1, 0], ['subject', 'sub-001', 0, 'studiedSpecimen', 0, 1], ['protocol', 'MRI protocol', 0, 'protocol', 1, 1],
    ['person', 'A. Researcher', 0, 'author', 2, 1], ['state', 'age 34 years', 1, 'studiedState', 0, 2]],
  [['dataset', 'v2.1', -1, '', 1, 0], ['subject', 'sub-014', 0, 'studiedSpecimen', 0, 1], ['protocol', 'Histology', 0, 'protocol', 1, 1],
    ['tissue', 'ts-03', 0, 'studiedSpecimen', 2, 1], ['state', 'week 4', 1, 'studiedState', 0, 2], ['tstate', 'fixed', 3, 'studiedState', 2, 2]],
]

const STEP = 0.55        // seconds between the cards of a scene
const FLY = 1.0          // seconds a card needs to fly in
const LINK = 0.6         // seconds to draw a link
const HOLD = 3.6         // seconds a finished scene stays
const FADE = 1.0

const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
const easeOut = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3)
const rnd = (a, b) => a + Math.random() * (b - a)

// The outline of the brain (side view) in a box x -0.5..0.5, y -0.4..0.4
const ELLIPSES = [[0, -0.06, 0.5, 0.34], [-0.04, 0.2, 0.3, 0.12], [0.34, 0.2, 0.13, 0.09]]
const insideBrain = (x, y) => ELLIPSES.some(([cx, cy, rx, ry]) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1)

export function buildNetwork(w, h) {
  const s = Math.min(w * 0.98, (h * 0.9) / 0.8)
  const ox = w / 2, oy = h / 2 - h * 0.02
  const want = Math.round(clamp((s * s) / 9000, 40, 110))
  const dmin = s * 0.05
  const pts = []
  for (let tries = 0; tries < 6000 && pts.length < want; tries++) {
    const x = rnd(-0.5, 0.5), y = rnd(-0.4, 0.4)
    if (!insideBrain(x, y)) continue
    if (pts.some(p => Math.hypot(p.x - x, p.y - y) * s < dmin)) continue
    pts.push({ x, y })
  }
  const nodes = pts.map(p => ({ bx: ox + p.x * s, by: oy + p.y * s, x: 0, y: 0, ph: rnd(0, 6.28), r: rnd(2, 3.8), lit: 0 }))
  const key = new Set(), edges = []
  nodes.forEach((a, i) => {
    nodes.map((b, j) => [j, Math.hypot(a.bx - b.bx, a.by - b.by)]).filter(([j]) => j !== i)
      .sort((p, q) => p[1] - q[1]).slice(0, 3).forEach(([j]) => {
        const k = i < j ? `${i}-${j}` : `${j}-${i}`
        if (!key.has(k)) { key.add(k); edges.push([i, j]) }
      })
  })
  return { nodes, edges, size: s }
}

// The free rectangles around the login card, where the cards can fly in
export function freeRects(w, h, card, margin = 20) {
  const c = card || { left: w / 2 - 220, right: w / 2 + 220, top: h / 2 - 170, bottom: h / 2 + 170 }
  const rects = [
    { name: 'left', x: margin, y: margin, w: c.left - 2 * margin, h: h - 2 * margin },
    { name: 'right', x: c.right + margin, y: margin, w: w - c.right - 2 * margin, h: h - 2 * margin },
    { name: 'top', x: margin, y: margin, w: w - 2 * margin, h: c.top - 2 * margin },
    { name: 'bottom', x: margin, y: c.bottom + margin, w: w - 2 * margin, h: h - c.bottom - 2 * margin },
  ]
  const fits = (r) => r.w >= 290 && r.h >= 190
  const sides = rects.slice(0, 2).filter(fits)
  if (sides.length) return sides
  return rects.slice(2).filter(fits).sort((a, b) => b.h - a.h)
}

export function layoutScene(def, rect) {
  const gap = 16
  const cw = clamp((rect.w - 2 * gap) / 3, 92, 148), ch = 46, rowGap = clamp((rect.h - 3 * ch) / 2.4, 26, 52)
  const bw = 3 * cw + 2 * gap, bh = 3 * ch + 2 * rowGap
  const slackX = Math.max(0, rect.w - bw), slackY = Math.max(0, rect.h - bh)
  const x0 = rect.x + slackX / 2 + rnd(-0.3, 0.3) * slackX, y0 = rect.y + slackY / 2 + rnd(-0.3, 0.3) * slackY
  return def.map(([type, value, parent, link, col, row], i) => ({
    type, value, parent, link, i, w: cw, h: ch,
    x: x0 + col * (cw + gap) + cw / 2, y: y0 + row * (ch + rowGap) + ch / 2,
  }))
}

const bez = (p0, p1, t) => { // the curve of a link, from the bottom of the parent to the top of the child
  const my = (p0.y + p1.y) / 2
  const u = 1 - t
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p0.x + 3 * u * t * t * p1.x + t * t * t * p1.x,
    y: u * u * u * p0.y + 3 * u * u * t * my + 3 * u * t * t * my + t * t * t * p1.y,
  }
}

const roundRect = (ctx, x, y, w, h, r) => { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h) }

export function startWelcomeAnimation(canvas, { still = false, cardEl = null } = {}) {
  const ctx = canvas.getContext('2d')
  let w = 0, h = 0, raf = 0, last = 0, time = 0
  let net = { nodes: [], edges: [], size: 0 }, pulses = [], rects = [], scenes = [], busy = new Set(), nextScene = 0, sceneCount = 0

  const build = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    w = canvas.clientWidth; h = canvas.clientHeight
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    net = buildNetwork(w, h)
    pulses = []; scenes = []; busy = new Set(); nextScene = time + 0.6
    const cr = cardEl && cardEl.getBoundingClientRect(), cv = canvas.getBoundingClientRect()
    const card = cr && cr.width ? { left: cr.left - cv.left, right: cr.right - cv.left, top: cr.top - cv.top, bottom: cr.bottom - cv.top } : null
    rects = freeRects(w, h, card)
  }

  const total = (n) => (n - 1) * STEP + FLY + LINK + HOLD + FADE
  const startScene = (rectIndex, age = 0) => {
    const def = SCENES[sceneCount++ % SCENES.length]
    const cards = layoutScene(def, rects[rectIndex])
    cards.forEach(c => { // each card flies in from the nearer side edge
      c.fromX = c.x < w / 2 ? -c.w : w + c.w; c.fromY = c.y + rnd(-70, 70)
    })
    scenes.push({ cards, rect: rectIndex, t: age, total: total(cards.length) })
    busy.add(rectIndex)
  }

  const drawRibbons = () => {
    const bands = [[LIME, 0.30, 0.10, 0.00021, 0.0], [GREEN, 0.52, 0.12, 0.00016, 2.1], [TEAL, 0.74, 0.10, 0.00013, 4.0]]
    for (const [col, yy, amp, speed, ph] of bands) {
      const base = h * yy, a = h * amp
      const g = ctx.createLinearGradient(0, base - a, 0, base + a * 3)
      g.addColorStop(0, `rgba(${col}, 0.13)`); g.addColorStop(1, `rgba(${col}, 0)`)
      ctx.fillStyle = g
      ctx.beginPath(); ctx.moveTo(0, h)
      for (let x = 0; x <= w + 16; x += 16) {
        const y = base + Math.sin(x * 0.0035 + time * 1000 * speed * 6 + ph) * a + Math.sin(x * 0.0011 - time * 1000 * speed * 3 + ph) * a * 0.8
        ctx.lineTo(x, y)
      }
      ctx.lineTo(w + 16, h); ctx.closePath(); ctx.fill()
    }
  }

  const drawNetwork = (dt) => {
    const { nodes, edges } = net
    for (const n of nodes) {
      n.x = n.bx + Math.sin(time * 0.6 + n.ph) * 3; n.y = n.by + Math.cos(time * 0.5 + n.ph) * 3
      n.lit = Math.max(0, n.lit - dt * 0.9)
    }
    ctx.lineWidth = 1
    for (const [i, j] of edges) {
      const a = nodes[i], b = nodes[j]
      ctx.strokeStyle = `rgba(${TEAL}, ${0.10 + Math.max(a.lit, b.lit) * 0.3})`
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke()
    }
    for (const n of nodes) {
      ctx.fillStyle = `rgba(${GREEN}, ${0.20 + n.lit * 0.7})`
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r + n.lit * 3, 0, 6.2832); ctx.fill()
    }
    if (!still) {
      if (pulses.length < 9 && edges.length && Math.random() < 0.07) {
        const e = edges[Math.floor(Math.random() * edges.length)], fwd = Math.random() < 0.5
        pulses.push({ from: fwd ? e[0] : e[1], to: fwd ? e[1] : e[0], t: 0, speed: rnd(0.5, 0.9) })
      }
      pulses = pulses.filter(p => {
        p.t += dt * p.speed
        const a = nodes[p.from], b = nodes[p.to], k = clamp(p.t, 0, 1)
        ctx.fillStyle = `rgba(${GREEN}, 0.95)`
        ctx.beginPath(); ctx.arc(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, 2.6, 0, 6.2832); ctx.fill()
        if (p.t >= 1) { b.lit = 1; return false }
        return true
      })
    }
  }

  const drawScene = (sc) => {
    const fadeOut = 1 - clamp((sc.t - (sc.total - FADE)) / FADE, 0, 1)
    ctx.globalAlpha = fadeOut
    const arrive = (c) => c.i * STEP + FLY
    sc.cards.forEach(c => { // links first
      if (c.parent < 0) return
      const p = sc.cards[c.parent]
      const k = clamp((sc.t - arrive(c)) / LINK, 0, 1)
      if (k <= 0) return
      const a = { x: p.x, y: p.y + p.h / 2 }, b = { x: c.x, y: c.y - c.h / 2 }
      ctx.strokeStyle = `rgba(${TEAL}, 0.55)`; ctx.lineWidth = 1.4
      ctx.beginPath(); ctx.moveTo(a.x, a.y)
      for (let s = 1; s <= 24; s++) { const q = bez(a, b, (s / 24) * easeOut(k)); ctx.lineTo(q.x, q.y) }
      ctx.stroke()
      const head = bez(a, b, easeOut(k))
      ctx.fillStyle = `rgba(${GREEN}, 1)`; ctx.beginPath(); ctx.arc(head.x, head.y, k < 1 ? 3.4 : 2.6, 0, 6.2832); ctx.fill()
      if (k >= 1 && c.link && c.w >= 120) {   // on a narrow screen the link names would overlap
        const m = bez(a, b, 0.5)
        ctx.font = `10px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
        const tw = ctx.measureText(c.link).width + 10
        ctx.fillStyle = 'rgba(255,255,255,0.92)'; roundRect(ctx, m.x - tw / 2, m.y - 8, tw, 16, 8); ctx.fill()
        ctx.fillStyle = `rgba(${TEAL}, 0.95)`; ctx.fillText(c.link, m.x, m.y + 0.5)
      }
    })
    sc.cards.forEach(c => {
      const k = easeOut((sc.t - c.i * STEP) / FLY)
      if (sc.t < c.i * STEP) return
      const x = c.fromX + (c.x - c.fromX) * k, y = c.fromY + (c.y - c.fromY) * k
      const ty = TYPES[c.type]
      ctx.globalAlpha = fadeOut * clamp(k * 2.5, 0, 1)
      ctx.shadowColor = 'rgba(7,20,13,0.10)'; ctx.shadowBlur = 12; ctx.shadowOffsetY = 3
      ctx.fillStyle = '#fff'; roundRect(ctx, x - c.w / 2, y - c.h / 2, c.w, c.h, 9); ctx.fill()
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0
      ctx.strokeStyle = `rgba(${ty.color}, 0.65)`; ctx.lineWidth = 1; ctx.stroke()
      ctx.fillStyle = `rgba(${ty.color}, 1)`; roundRect(ctx, x - c.w / 2 + 8, y - c.h / 2 + 11, 6, 6, 3); ctx.fill()
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle'
      ctx.fillStyle = 'rgba(77,77,77,0.95)'; ctx.font = `600 8.5px ${MONO}`
      let label = ty.label
      while (label.length > 3 && ctx.measureText(label).width > c.w - 30) label = label.slice(0, -2).trimEnd() + '…'
      ctx.fillText(label, x - c.w / 2 + 20, y - c.h / 2 + 14)
      ctx.fillStyle = `rgba(${INK}, 1)`; ctx.font = `500 13px ${SANS}`
      ctx.fillText(c.value, x - c.w / 2 + 10, y + 8)
    })
    ctx.globalAlpha = 1
  }

  const frame = (now) => {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016
    last = now; time += dt
    ctx.clearRect(0, 0, w, h)
    drawRibbons()
    drawNetwork(dt)
    // scenes: one at a time in each free rectangle, the next one a little later
    if (rects.length && time >= nextScene) {
      const free = rects.map((_, i) => i).filter(i => !busy.has(i))
      if (free.length) { startScene(free[0]); nextScene = time + rnd(2.5, 4.5) }
    }
    scenes = scenes.filter(sc => {
      sc.t += dt
      if (sc.t >= sc.total) { busy.delete(sc.rect); return false }
      drawScene(sc)
      return true
    })
    raf = requestAnimationFrame(frame)
  }

  build()
  if (still) { // one picture: the network and finished scenes
    rects.forEach((_, i) => startScene(i, total(5) - FADE - 0.2))
    time = 1; frame(16); cancelAnimationFrame(raf)
  } else raf = requestAnimationFrame(frame)
  const onResize = () => build()
  window.addEventListener('resize', onResize)
  return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', onResize) }
}
