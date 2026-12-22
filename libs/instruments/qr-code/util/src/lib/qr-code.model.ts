import { QrEcc } from '@okr/system-alias-util';

/** Error correction levels in ascending strength: L 7 %, M 15 %, Q 25 %, H 30 % of the code may be damaged. */
export const QR_ECC_LEVELS: readonly QrEcc[] = ['L', 'M', 'Q', 'H'];

/** Edge lengths offered for the PNG download, in pixels. The SVG scales freely and needs none. */
export const QR_PNG_SIZES: readonly number[] = [256, 512, 1024, 2048];

/** Per-device settings of the generator; the text is kept too, so a reload does not lose it. */
export interface QrCodeSettings {
  text: string;
  ecc: QrEcc;
  /** Colour of the dark modules, `#rrggbb`. */
  dark: string;
  /** Background colour, `#rrggbb`. */
  light: string;
  /** Edge length of the PNG download in pixels, one of `QR_PNG_SIZES`. */
  pngSize: number;
}

export const DEFAULT_QR_CODE_SETTINGS: QrCodeSettings = {
  text: '',
  ecc: 'M',
  dark: '#000000',
  light: '#ffffff',
  pngSize: 1024,
};
