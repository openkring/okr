import {
  BUTTON_CONFIG_SHAPE, BUTTON_STYLE_SHAPE, ButtonAction, ButtonActionConfig, ButtonConfig, ButtonSection, ButtonStyle, ColorIonic, ICON_CONFIG_SHAPE, IconConfig,
  Slot, ViewPosition,
} from '@okr/shared-models';

import { DEFAULT_BUTTON_ICON_SIZE } from './section-limits';

/**
 * The simple settings of an «Aktions-Button» in the button editor: a look (preset), a size and where the icon stands. Each one writes
 * the fields a button has always stored (`ButtonStyle`, `IconConfig`), so readers and older apps draw it as before. A button whose
 * stored fields match no preset or size shows none of them as chosen; it keeps its fields until one is picked.
 */

export const BUTTON_PRESETS = ['main', 'outline', 'link', 'round', 'emergency'] as const;
export type ButtonPreset = (typeof BUTTON_PRESETS)[number];

/** 'xl' since 2026-11; 'wide' (the whole width) is no longer offered, a stored one shows as a size of its own */
export const BUTTON_SIZES = ['s', 'm', 'l', 'xl'] as const;
export type ButtonSize = (typeof BUTTON_SIZES)[number];

export const ICON_PLACEMENTS = ['none', 'start', 'end', 'icon-only'] as const;
export type IconPlacement = (typeof ICON_PLACEMENTS)[number];

/** the name the emergency button had before it was an ordinary button (until its documents are patched) */
export const LEGACY_EMERGENCY_BUTTON_NAME = 'emergency-button';
/** about 2 cm across: 76 CSS px at 96 px per inch (how big it is on a screen depends on the device) */
export const EMERGENCY_BUTTON_DIAMETER = '76';
export const EMERGENCY_BUTTON_LABEL = 'Hilfe !';
/** the former label of a new button; a stored one is still recognised (and replaced when a file that is no PDF is uploaded) */
export const DOWNLOAD_BUTTON_LABEL = 'PDF herunterladen';
/** the text beside a new button: it has no label, only the PDF icon */
export const DOWNLOAD_BUTTON_TEXT = '<p>Klicke auf das pdf Icon, um die Datei herunter zu laden.</p>';
/** the label the default becomes when the file uploaded into a new button is no PDF */
export const FILE_DOWNLOAD_BUTTON_LABEL = 'Datei herunterladen';
const PDF_ICON = 'filetypes:pdf';

/** height of a button with a label; width follows the label ('auto') */
const HEIGHTS: Record<ButtonSize, string> = { s: '36', m: '44', l: '56', xl: '68' };
/** diameter of a round button */
const DIAMETERS: Record<ButtonSize, string> = { s: '48', m: '60', l: EMERGENCY_BUTTON_DIAMETER, xl: '92' };
/** icon in px that goes with a size; L is the size of a new button, so it takes the default */
const ICON_SIZES: Record<ButtonSize, number> = { s: 20, m: 24, l: DEFAULT_BUTTON_ICON_SIZE, xl: 48 };
const AUTO = 'auto';

type PresetLook = Pick<ButtonStyle, 'shape' | 'fill' | 'color'>;
const LOOKS: Record<ButtonPreset, PresetLook> = {
  main:      { shape: 'default', fill: 'solid',   color: ColorIonic.Primary },
  outline:   { shape: 'default', fill: 'outline', color: ColorIonic.Primary },
  link:      { shape: 'default', fill: 'clear',   color: ColorIonic.Primary },
  round:     { shape: 'round',   fill: 'solid',   color: ColorIonic.Primary },
  emergency: { shape: 'round',   fill: 'solid',   color: ColorIonic.Danger },
};

/** the icon a new choice of action suggests when the button has none; '' = none */
const SUGGESTED_ICONS: Partial<Record<ButtonAction, string>> = {
  [ButtonAction.Download]: 'download',
  [ButtonAction.Zoom]: 'search',
  [ButtonAction.Notify]: 'calendar',
  [ButtonAction.Workflow]: 'process',
  [ButtonAction.Contract]: 'contract',
  [ButtonAction.ContractDocument]: 'contract',
};

const isRound = (style: Partial<ButtonStyle> | undefined): boolean => style?.shape === 'round';

function styleOf(config: Partial<ButtonConfig> | undefined): ButtonStyle {
  return { ...BUTTON_STYLE_SHAPE, ...(config?.style ?? {}) };
}

function iconOf(config: Partial<ButtonConfig> | undefined): IconConfig {
  return { ...ICON_CONFIG_SHAPE, ...(config?.icon ?? {}) };
}

function actionOf(config: Partial<ButtonConfig> | undefined): ButtonActionConfig {
  return { ...BUTTON_CONFIG_SHAPE.action, ...(config?.action ?? {}) } as ButtonActionConfig;
}

/** The whole config, with every part there: older documents may lack icon, style or action. */
export function buttonConfigOf(config: Partial<ButtonConfig> | undefined): ButtonConfig {
  return { ...(config ?? {}), icon: iconOf(config), style: styleOf(config), action: actionOf(config) } as ButtonConfig;
}

// ---------------------------------------------------- presets ----------------------------------------------------

/** The preset whose look the button has; 'emergency' only with its action. undefined: a look of its own. */
export function buttonPresetOf(config: Partial<ButtonConfig> | undefined): ButtonPreset | undefined {
  const style = styleOf(config);
  if (actionOf(config).type === ButtonAction.Emergency) return 'emergency';
  return BUTTON_PRESETS.find((preset) => preset !== 'emergency' && LOOKS[preset].shape === style.shape && LOOKS[preset].fill === style.fill
    && LOOKS[preset].color === style.color);
}

/**
 * Gives the button the look of a preset. Its size stays where it fits (a round one takes its diameter, one that was round a label's
 * size). 'emergency' is a whole button: red, round, 2 cm, «Hilfe !», no icon and the alarm as its action. Leaving it for another
 * preset leaves the alarm: the action becomes «Keine» and has to be chosen; the label stays, so the button is never empty.
 */
export function applyButtonPreset(config: Partial<ButtonConfig> | undefined, preset: ButtonPreset): ButtonConfig {
  const current = buttonConfigOf(config);
  if (preset === 'emergency') return emergencyButtonConfig(current);
  const size = buttonSizeOf(current.style) ?? 'm';
  let style: ButtonStyle = { ...current.style, ...LOOKS[preset] };
  style = applyButtonSize(style, size);
  let icon = current.icon;
  let action = current.action;
  if (action.type === ButtonAction.Emergency) action = { ...action, type: ButtonAction.None };
  if (preset === 'round') {
    const placed = applyIconPlacement(current, 'icon-only');
    style = { ...style, label: placed.style.label };
    icon = placed.icon;
    action = { ...action, altText: placed.action.altText };
  }
  return { ...current, style, icon, action };
}

/** The emergency button (red, round, about 2 cm, «Hilfe !», no icon, the alarm); what else the config holds stays. */
export function emergencyButtonConfig(config?: Partial<ButtonConfig>): ButtonConfig {
  const current = buttonConfigOf(config);
  return {
    ...current,
    style: { ...current.style, ...LOOKS.emergency, label: EMERGENCY_BUTTON_LABEL, width: EMERGENCY_BUTTON_DIAMETER, height: EMERGENCY_BUTTON_DIAMETER },
    icon: { ...current.icon, name: '', slot: 'start' },
    action: { ...current.action, type: ButtonAction.Emergency, url: '' },
  };
}

// ----------------------------------------------------- sizes -----------------------------------------------------

/** The size the stored width and height make; undefined: one of its own (typed in pixels). */
export function buttonSizeOf(style: Partial<ButtonStyle> | undefined): ButtonSize | undefined {
  const width = String(style?.width ?? '').trim();
  const height = String(style?.height ?? '').trim();
  if (isRound(style)) return BUTTON_SIZES.find((size) => width === DIAMETERS[size] && height === DIAMETERS[size]);
  return BUTTON_SIZES.find((size) => width === AUTO && height === HEIGHTS[size]);
}

/** Width and height of a size; a round button is as wide as high. */
export function applyButtonSize(style: ButtonStyle, size: ButtonSize): ButtonStyle {
  if (isRound(style)) return { ...style, width: DIAMETERS[size], height: DIAMETERS[size] };
  return { ...style, width: AUTO, height: HEIGHTS[size] };
}

/** What picking a size in the editor does: the button takes its width and height, the icon the size that goes with it. */
export function applyButtonSizeWithIcon(config: Partial<ButtonConfig> | undefined, size: ButtonSize): ButtonConfig {
  const current = buttonConfigOf(config);
  return { ...current, style: applyButtonSize(current.style, size), icon: { ...current.icon, size: ICON_SIZES[size] } };
}

/** The sizes a button may take (the same for every shape). */
export function buttonSizesFor(_style?: Partial<ButtonStyle>): readonly ButtonSize[] {
  return BUTTON_SIZES;
}

// ----------------------------------------------------- icon -----------------------------------------------------

/** Where the icon stands: 'none' without a name. 'none' as a stored slot reads as 'start' (it never hid the icon). */
export function iconPlacementOf(icon: Partial<IconConfig> | undefined): IconPlacement {
  if (!icon?.name) return 'none';
  return icon.slot === 'end' || icon.slot === 'icon-only' ? icon.slot : 'start';
}

/**
 * Places the icon. 'none' removes its name; any other place gives it one (the action's, else 'add') if it has none.
 * 'icon-only' shows no label: a label that was there becomes the alt text, if that is empty, so the button still has a name.
 * Leaving 'icon-only' brings that alt text back as the label when the label is empty.
 */
export function applyIconPlacement(config: Partial<ButtonConfig> | undefined, placement: IconPlacement): ButtonConfig {
  const current = buttonConfigOf(config);
  let { style, action } = current;
  if (placement === 'none') return { ...current, icon: { ...current.icon, name: '' } };
  const name = current.icon.name || suggestedIcon(current.action.type) || 'add';
  const icon: IconConfig = { ...current.icon, name, slot: placement as Slot };
  if (placement === 'icon-only' && style.label) {
    action = { ...action, altText: action.altText || style.label };
    style = { ...style, label: '' };
  } else if (placement !== 'icon-only' && !style.label && action.altText) {
    style = { ...style, label: action.altText };
  }
  return { ...current, icon, style, action };
}

/** The icon an action suggests; '' for one that suggests none. */
export function suggestedIcon(action: ButtonAction | undefined): string {
  return action === undefined ? '' : SUGGESTED_ICONS[action] ?? '';
}

/**
 * Chooses what the button does. The url stays (it means something else for each action, so the form asks for it again); an icon is
 * suggested when the button has a place for one but no name. Choosing the alarm makes it the emergency button.
 */
export function applyButtonAction(config: Partial<ButtonConfig> | undefined, type: ButtonAction): ButtonConfig {
  const current = buttonConfigOf(config);
  if (type === ButtonAction.Emergency) return emergencyButtonConfig(current);
  const left = current.action.type === ButtonAction.Emergency ? applyButtonPreset(current, 'main') : current;
  return { ...left, action: { ...left.action, type } };
}

// --------------------------------------------------- download ---------------------------------------------------

/**
 * A new button: a large text link without a label, only the PDF icon, that downloads its file; the text beside it
 * (`DOWNLOAD_BUTTON_TEXT`) says what to click. The file is uploaded in the editor (or its address typed); until then the
 * button has no url and cannot be saved.
 */
export function downloadButtonConfig(): ButtonConfig {
  const style = applyButtonSize({ ...BUTTON_STYLE_SHAPE, ...LOOKS.link, label: '' }, 'l');
  return {
    style,
    icon: { name: PDF_ICON, size: DEFAULT_BUTTON_ICON_SIZE, slot: 'start' },
    action: { type: ButtonAction.Download, url: '', altText: '' },
  } as ButtonConfig;
}

/**
 * The button after a file was uploaded into it: it downloads that file. Its alt text, unless one is there, becomes the section's
 * title, else the name of the file. A file that is no PDF does not keep the PDF icon (it becomes 'download'), nor the former
 * default label «PDF herunterladen».
 */
export function withUploadedFile(config: Partial<ButtonConfig> | undefined, file: { url: string; name: string }, title?: string): ButtonConfig {
  const current = buttonConfigOf(config);
  const isPdf = /\.pdf$/i.test(file.name);
  const icon = !isPdf && current.icon.name === PDF_ICON ? { ...current.icon, name: 'download' } : current.icon;
  const style = !isPdf && current.style.label === DOWNLOAD_BUTTON_LABEL ? { ...current.style, label: FILE_DOWNLOAD_BUTTON_LABEL } : current.style;
  const action = { ...current.action, type: ButtonAction.Download, url: file.url, altText: current.action.altText || title?.trim() || file.name };
  return { ...current, style, icon, action };
}

// -------------------------------------------------- emergency --------------------------------------------------

/** Whether a button raises the alarm: by its action, or (until its document is patched) by its former name. */
export function isEmergencyButton(section: Pick<ButtonSection, 'name' | 'properties'> | undefined): boolean {
  return section?.properties?.action?.type === ButtonAction.Emergency || section?.name === LEGACY_EMERGENCY_BUTTON_NAME;
}

/**
 * A button as readers see it. The emergency button of the time before `ButtonAction.Emergency` was recognised by its name and drawn
 * with a fixed look: such a document is shown as the emergency button, with the button above its text, until it is patched.
 * Any other section comes back as it is.
 */
export function withLegacyEmergency(section: ButtonSection): ButtonSection {
  if (section.name !== LEGACY_EMERGENCY_BUTTON_NAME || section.properties?.action?.type === ButtonAction.Emergency) return section;
  const content = { ...section.content, position: ViewPosition.Top };
  return { ...section, content, properties: emergencyButtonConfig(section.properties) };
}

/**
 * A button that raises the alarm always looks like the emergency button (red, round, solid, no icon), whatever its stored style
 * says: a press sends name, phone number and location, so it must never look like a harmless button. Label and size are the
 * editor's choice: the label (e.g. «SOS») unless empty («Hilfe !»), the size if it is one of the round sizes (else about 2 cm).
 * Any other section comes back as it is.
 */
export function withFixedEmergencyLook(section: ButtonSection): ButtonSection {
  if (section.properties?.action?.type !== ButtonAction.Emergency) return section;
  const stored = styleOf(section.properties);
  const fixed = emergencyButtonConfig(section.properties);
  let style = fixed.style;
  const label = (stored.label ?? '').trim();
  if (label) style = { ...style, label };
  const size = buttonSizeOf({ ...stored, shape: 'round' });
  if (size) style = applyButtonSize(style, size);
  return { ...section, properties: { ...fixed, style } };
}
