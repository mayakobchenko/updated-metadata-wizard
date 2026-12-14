import { theme as antTheme } from 'antd'

// The look of the EBRAINS design system (the same tokens and fonts as the curation platform and the curation
// validator), on top of Ant Design. The wizard is light only.
export const FONT = '"IBM Plex Sans", Inter, Helvetica, Arial, sans-serif'

export const antdTheme = {
  algorithm: antTheme.defaultAlgorithm,
  token: {
    colorPrimary: '#00B56F',
    colorLink: '#007734',
    colorSuccess: '#00a94f',
    colorSuccessBg: '#effff3', colorSuccessBorder: '#bdeccb',
    colorErrorBg: '#fff0f1', colorErrorBorder: '#ffc9cd',
    colorWarningBg: '#fff9e0', colorWarningBorder: '#f1e3a0',
    colorInfoBg: '#eef5fd', colorInfoBorder: '#c8dcf5',
    colorWarning: '#e0a000',
    colorError: '#d01111',
    colorInfo: '#15496D',
    colorBgLayout: '#F9FAFB',
    colorBgContainer: '#FFFFFF',
    colorBorder: '#dcdcdc',
    colorBorderSecondary: '#ececec',
    colorText: '#07140D',
    colorTextSecondary: '#4d4d4d',
    colorTextTertiary: '#6e6e6e',
    borderRadius: 8,
    borderRadiusLG: 12,
    fontFamily: FONT,
    fontSize: 14,
  },
  components: {
    Button: { primaryColor: '#07140D', fontWeight: 600, primaryShadow: 'none', defaultShadow: 'none' },
    Table: { headerBg: '#f5f6f6', headerColor: '#4d4d4d', headerSplitColor: 'transparent', borderColor: '#ececec' },
    Tabs: { itemSelectedColor: '#007734', inkBarColor: '#00B56F', titleFontSize: 14 },
    Alert: { borderRadiusLG: 12 },
    Segmented: { itemSelectedBg: '#00B56F', itemSelectedColor: '#07140D' },
    Steps: { colorPrimary: '#00B56F' },
  },
}
