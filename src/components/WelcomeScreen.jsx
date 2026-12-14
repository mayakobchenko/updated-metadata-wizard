import { useEffect, useRef } from 'react'
import { Button } from 'antd'
import { LoginOutlined } from '@ant-design/icons'

// The welcome screen: metadata fields (title, ORCID, species, age ...) drift in from the left like the answers of a
// form and settle as nodes of the growing graph on the right. That is what the wizard does: form answers become
// the Knowledge Graph. Plain canvas, no library; a still picture for people who prefer reduced motion.
const WORDS = ['title', 'ORCID', 'license', 'species', 'age', 'strain', 'author', 'technique', 'funding', 'sex',
  'Subject', 'TissueSample', 'DOI', 'handedness', 'embargo', 'custodian', 'weight', 'laterality', 'keywords', 'homepage']
const GREEN = '0, 181, 111'

function useGraphCanvas(ref) {
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return undefined
    const ctx = canvas.getContext('2d')
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    let w = 0, h = 0, raf = 0
    const rnd = (a, b) => a + Math.random() * (b - a)
    let nodes = [], chips = []

    const build = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      w = canvas.clientWidth; h = canvas.clientHeight
      canvas.width = w * dpr; canvas.height = h * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const count = Math.round(Math.min(34, Math.max(14, (w * h) / 42000)))
      nodes = Array.from({ length: count }, () => ({ x: rnd(w * 0.34, w), y: rnd(0, h), vx: rnd(-0.12, 0.12), vy: rnd(-0.12, 0.12), lit: 0, r: rnd(3, 6) }))
      chips = []
    }

    const spawn = () => {
      const target = nodes[Math.floor(Math.random() * nodes.length)]
      chips.push({ word: WORDS[Math.floor(Math.random() * WORDS.length)], x: rnd(-40, w * 0.12), y: rnd(h * 0.08, h * 0.92), target, t: 0, speed: rnd(0.0016, 0.0032) })
    }

    const frame = () => {
      ctx.clearRect(0, 0, w, h)
      for (const n of nodes) { // drift, bounce softly inside the right part of the screen
        n.x += n.vx; n.y += n.vy
        if (n.x < w * 0.3 || n.x > w) n.vx *= -1
        if (n.y < 0 || n.y > h) n.vy *= -1
        n.lit = Math.max(0, n.lit - 0.006)
      }
      ctx.lineWidth = 1
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j], d = Math.hypot(a.x - b.x, a.y - b.y)
        if (d < 190) { ctx.strokeStyle = `rgba(${GREEN}, ${(1 - d / 190) * 0.32 + Math.max(a.lit, b.lit) * 0.25})`; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke() }
      }
      for (const n of nodes) {
        ctx.fillStyle = `rgba(${GREEN}, ${0.25 + n.lit * 0.7})`
        ctx.beginPath(); ctx.arc(n.x, n.y, n.r + n.lit * 4, 0, 6.2832); ctx.fill()
        ctx.strokeStyle = `rgba(${GREEN}, 0.6)`; ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 3, 0, 6.2832); ctx.stroke()
      }
      ctx.font = '12px "IBM Plex Mono", "Courier New", monospace'
      chips = chips.filter(c => {
        c.t += c.speed
        const e = c.t * c.t * (3 - 2 * c.t) // ease in and out
        const x = c.x + (c.target.x - c.x) * e, y = c.y + (c.target.y - c.y) * e
        const alpha = c.t < 0.85 ? 0.9 : Math.max(0, (1 - c.t) / 0.15) * 0.9
        const tw = ctx.measureText(c.word).width + 14
        ctx.fillStyle = `rgba(255,255,255,${alpha})`; ctx.strokeStyle = `rgba(${GREEN}, ${alpha * 0.55})`
        ctx.beginPath(); ctx.roundRect(x - tw / 2, y - 11, tw, 22, 11); ctx.fill(); ctx.stroke()
        ctx.fillStyle = `rgba(7, 20, 13, ${alpha})`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(c.word, x, y)
        if (c.t >= 1) { c.target.lit = 1; return false }
        return true
      })
      if (chips.length < 9 && Math.random() < 0.05) spawn()
      raf = requestAnimationFrame(frame)
    }

    build()
    if (still) { // one still picture: a few chips on their way
      for (let i = 0; i < 7; i++) { spawn(); chips[i].t = 0.25 + i * 0.1 }
      frame(); cancelAnimationFrame(raf)
    } else raf = requestAnimationFrame(frame)
    const onResize = () => build()
    window.addEventListener('resize', onResize)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', onResize) }
  }, [ref])
}

export default function WelcomeScreen({ onLogin }) {
  const canvasRef = useRef(null)
  useGraphCanvas(canvasRef)
  return (
    <div className="welcome" role="dialog" aria-modal="true" aria-label="Welcome to the EBRAINS Metadata Wizard">
      <canvas ref={canvasRef} className="welcome-canvas" aria-hidden="true" />
      <div className="welcome-card">
        <img src="/ebrains-logo.svg" alt="EBRAINS" className="welcome-logo" />
        <h1>Metadata Wizard</h1>
        <p className="welcome-sub">Describe your dataset step by step. Your answers become metadata in the EBRAINS Knowledge Graph.</p>
        <Button type="primary" size="large" icon={<LoginOutlined />} onClick={onLogin}>Sign in with EBRAINS</Button>
        <p className="welcome-help">Use the EBRAINS account that has the email address given in your curation request.</p>
      </div>
    </div>
  )
}
