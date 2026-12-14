import { Button, Tooltip } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import LoginButton from './LoginButton'
import { useAuthContext } from './context/NewContextProvider.jsx'

const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('') || '?'

// The top bar of the EBRAINS look: logo and name of the tool on the left, the person and the log-in on the right.
export default function TopBar({ onDownload }) {
  const user = useAuthContext()?.user
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href="/">
          <img src="/ebrains-logo.svg" alt="EBRAINS" />
          <span className="brand-name">Metadata Wizard</span>
        </a>
        <div className="topbar-space" />
        <Tooltip title="Download a summary of your metadata">
          <Button icon={<DownloadOutlined />} onClick={onDownload}>Download form data</Button>
        </Tooltip>
        <div className="userchip">
          {user && <><span className="avatar">{initials(user.fullname)}</span><span className="username">{user.fullname}</span></>}
          <LoginButton />
        </div>
      </div>
    </header>
  )
}
