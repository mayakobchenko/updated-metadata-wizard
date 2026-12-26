import { useEffect, useRef } from 'react'
import { Button } from 'antd'
import { LoginOutlined } from '@ant-design/icons'
import { startWelcomeAnimation } from './welcomeAnimation.js'

// The welcome screen. Behind the login card: ribbons of light, a network shaped like a brain and small metadata cards that fly in
// and link up into a graph (see welcomeAnimation.js). A still picture for people who prefer reduced motion.

export default function WelcomeScreen({ onLogin }) {
  const canvasRef = useRef(null)
  const cardRef = useRef(null)
  useEffect(() => {
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    return startWelcomeAnimation(canvasRef.current, { still, cardEl: cardRef.current })
  }, [])
  return (
    <div className="welcome" role="dialog" aria-modal="true" aria-label="Welcome to the EBRAINS Metadata Wizard">
      <canvas ref={canvasRef} className="welcome-canvas" aria-hidden="true" />
      <div className="welcome-card" ref={cardRef}>
        <img src="/ebrains-logo.svg" alt="EBRAINS" className="welcome-logo" />
        <h1>Metadata Wizard</h1>
        <p className="welcome-sub">Describe your dataset step by step. Your answers become metadata in the EBRAINS Knowledge Graph.</p>
        <Button type="primary" size="large" icon={<LoginOutlined />} onClick={onLogin}>Sign in with EBRAINS</Button>
        <p className="welcome-help">Use the EBRAINS account that has the email address given in your curation request.</p>
      </div>
    </div>
  )
}
