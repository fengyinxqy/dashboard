import type { GlobalThemeOverrides } from 'naive-ui';

export const lightThemeOverrides: GlobalThemeOverrides = {
  common: {
    fontFamily:
      "'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
    fontFamilyMono:
      "'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    primaryColor: '#2563EB',
    primaryColorHover: '#1D4ED8',
    primaryColorPressed: '#1E40AF',
    primaryColorSuppl: '#3B82F6',
    infoColor: '#2563EB',
    successColor: '#15803D',
    warningColor: '#B45309',
    errorColor: '#DC2626',
    bodyColor: '#F7F7F5',
    cardColor: '#FFFFFF',
    modalColor: '#FFFFFF',
    popoverColor: '#FFFFFF',
    tableColor: '#FFFFFF',
    inputColor: '#FFFFFF',
    borderColor: '#E6E6E2',
    dividerColor: '#E6E6E2',
    textColorBase: '#18181B',
    textColor1: '#18181B',
    textColor2: '#52525B',
    textColor3: '#71717A',
    borderRadius: '8px',
    borderRadiusSmall: '6px',
  },
  Card: {
    borderRadius: '12px',
    borderColor: '#E6E6E2',
    color: '#FFFFFF',
    paddingMedium: '18px 20px',
  },
  Button: {
    borderRadiusMedium: '8px',
    borderRadiusSmall: '6px',
    fontWeight: '500',
  },
  Input: {
    borderRadius: '8px',
    border: '1px solid #E6E6E2',
    borderHover: '1px solid #C8C8C0',
    borderFocus: '1px solid #2563EB',
    boxShadowFocus: '0 0 0 2px rgba(37, 99, 235, 0.14)',
  },
  Modal: {
    borderRadius: '12px',
  },
};

export const darkThemeOverrides: GlobalThemeOverrides = {
  common: {
    fontFamily:
      "'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
    fontFamilyMono:
      "'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    primaryColor: '#3B82F6',
    primaryColorHover: '#60A5FA',
    primaryColorPressed: '#2563EB',
    primaryColorSuppl: '#60A5FA',
    infoColor: '#3B82F6',
    successColor: '#4ADE80',
    warningColor: '#FBBF24',
    errorColor: '#F87171',
    bodyColor: '#121316',
    cardColor: '#1A1C20',
    modalColor: '#1A1C20',
    popoverColor: '#202329',
    tableColor: '#1A1C20',
    inputColor: '#16181C',
    borderColor: '#2A2D34',
    dividerColor: '#2A2D34',
    textColorBase: '#F4F4F5',
    textColor1: '#F4F4F5',
    textColor2: '#A1A1AA',
    textColor3: '#7C7F88',
    borderRadius: '8px',
    borderRadiusSmall: '6px',
  },
  Card: {
    borderRadius: '12px',
    borderColor: '#2A2D34',
    color: '#1A1C20',
    paddingMedium: '18px 20px',
  },
  Button: {
    borderRadiusMedium: '8px',
    borderRadiusSmall: '6px',
    fontWeight: '500',
  },
  Input: {
    borderRadius: '8px',
    border: '1px solid #2A2D34',
    borderHover: '1px solid #3F4450',
    borderFocus: '1px solid #3B82F6',
    boxShadowFocus: '0 0 0 2px rgba(59, 130, 246, 0.2)',
  },
  Modal: {
    borderRadius: '12px',
  },
};
