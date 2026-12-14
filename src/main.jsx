import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@ant-design/v5-patch-for-react-19'
import { ConfigProvider } from 'antd'
import '@ebrains/assets/styles/vars.css'
import './index.css'
import { antdTheme } from './theme.js'
import App from './App.jsx'
import { normalizeWizardUrl } from './components/wizardUrl.js'

normalizeWizardUrl()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ConfigProvider theme={antdTheme}>
      <App />
    </ConfigProvider>
  </StrictMode>,
)
