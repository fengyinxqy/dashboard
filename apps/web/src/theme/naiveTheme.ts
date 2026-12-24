import type { GlobalThemeOverrides } from 'naive-ui';

const FONT_SANS =
  "'Segoe UI Variable', 'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', sans-serif";
const FONT_MONO =
  "'Cascadia Mono', 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

export const lightThemeOverrides: GlobalThemeOverrides = {
  common: {
    fontFamily: FONT_SANS,
    fontFamilyMono: FONT_MONO,
    primaryColor: '#0F766E',
    primaryColorHover: '#0D5E58',
    primaryColorPressed: '#115E59',
    primaryColorSuppl: '#14B8A6',
    infoColor: '#0E7490',
    successColor: '#15803D',
    warningColor: '#B45309',
    errorColor: '#DC2626',
    bodyColor: '#F1F4F8',
    cardColor: '#FFFFFF',
    modalColor: '#FFFFFF',
    popoverColor: '#FFFFFF',
    tableColor: '#FFFFFF',
    inputColor: '#FFFFFF',
    borderColor: '#DCE2EC',
    dividerColor: '#DCE2EC',
    textColorBase: '#0F172A',
    textColor1: '#0F172A',
    textColor2: '#475569',
    textColor3: '#64748B',
    borderRadius: '8px',
    borderRadiusSmall: '6px',
  },
  Card: {
    borderRadius: '10px',
    borderColor: '#DCE2EC',
    color: '#FFFFFF',
    paddingMedium: '16px 18px',
  },
  Button: {
    borderRadiusMedium: '7px',
    borderRadiusSmall: '6px',
    fontWeight: '500',
  },
  Input: {
    borderRadius: '7px',
    border: '1px solid #DCE2EC',
    borderHover: '1px solid #B6C3D5',
    borderFocus: '1px solid #0F766E',
    boxShadowFocus: '0 0 0 2px rgba(15, 118, 110, 0.16)',
  },
  Modal: {
    borderRadius: '12px',
  },
  Drawer: {
    color: '#FFFFFF',
  },
};

export const darkThemeOverrides: GlobalThemeOverrides = {
  common: {
    fontFamily: FONT_SANS,
    fontFamilyMono: FONT_MONO,
    primaryColor: '#2DD4BF',
    primaryColorHover: '#5EEAD4',
    primaryColorPressed: '#14B8A6',
    primaryColorSuppl: '#5EEAD4',
    infoColor: '#38BDF8',
    successColor: '#4ADE80',
    warningColor: '#FBBF24',
    errorColor: '#F87171',
    bodyColor: '#0D1117',
    cardColor: '#151B23',
    modalColor: '#151B23',
    popoverColor: '#1B222C',
    tableColor: '#151B23',
    inputColor: '#11161D',
    borderColor: '#283342',
    dividerColor: '#283342',
    textColorBase: '#F0F6FC',
    textColor1: '#F0F6FC',
    textColor2: '#9FB0C5',
    textColor3: '#7B8FA6',
    borderRadius: '8px',
    borderRadiusSmall: '6px',
  },
  Card: {
    borderRadius: '10px',
    borderColor: '#283342',
    color: '#151B23',
    paddingMedium: '16px 18px',
  },
  Button: {
    borderRadiusMedium: '7px',
    borderRadiusSmall: '6px',
    fontWeight: '500',
    textColorPrimary: '#06211E',
    textColorHoverPrimary: '#06211E',
    textColorPressedPrimary: '#06211E',
    textColorFocusPrimary: '#06211E',
  },
  Input: {
    borderRadius: '7px',
    border: '1px solid #283342',
    borderHover: '1px solid #3C4D63',
    borderFocus: '1px solid #2DD4BF',
    boxShadowFocus: '0 0 0 2px rgba(45, 212, 191, 0.2)',
  },
  Modal: {
    borderRadius: '12px',
  },
  Drawer: {
    color: '#151B23',
  },
};
