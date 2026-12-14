import { ConfigProvider } from 'antd'
import { antdTheme } from '../theme.js'

// Kept for the components that wrap themselves: they get the same EBRAINS theme as the rest of the page.
const EbrainsConfigProvider = ({ children, ...props }) => (
  <ConfigProvider theme={antdTheme} {...props}>
    {children}
  </ConfigProvider>
)

export default EbrainsConfigProvider
