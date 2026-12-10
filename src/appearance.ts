export type ThemeId = "midnight" | "ocean" | "violet" | "forest" | "ember";
export type UiFontId = "system" | "segoe" | "inter" | "arial" | "custom";
export type CodeFontId =
  | "cascadia-code"
  | "cascadia-mono"
  | "consolas"
  | "jetbrains-mono"
  | "fira-code"
  | "caskaydia-nerd"
  | "jetbrains-nerd"
  | "fira-nerd"
  | "meslo-nerd"
  | "custom";

export interface AppearanceSettings {
  theme: ThemeId;
  accentColor: string;
  uiFont: UiFontId;
  customUiFont: string;
  codeFont: CodeFontId;
  customCodeFont: string;
  codeFontSize: number;
  /** Executable path of the default local shell; empty means the system default. */
  defaultShell: string;
  shellArgs: string;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  scrollback: number;
}

export type CursorStyle = "block" | "bar" | "underline";

export interface ThemePreset {
  id: ThemeId;
  label: string;
  description: string;
  accent: string;
  background: string;
  rail: string;
  panel: string;
  workspace: string;
  surface: string;
  surfaceRaised: string;
  surfaceHover: string;
  border: string;
  input: string;
  modal: string;
  terminal: string;
  editor: string;
}

export const APPEARANCE_STORAGE_KEY = "iridium.appearance";

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "midnight",
    label: "Midnight",
    description: "Cool blue · deep charcoal",
    accent: "#70aaff",
    background: "#0a0c11",
    rail: "#0e1117",
    panel: "#11151c",
    workspace: "#0c0f14",
    surface: "#101319",
    surfaceRaised: "#151920",
    surfaceHover: "#1b212a",
    border: "#242a34",
    input: "#0d1015",
    modal: "#151a22",
    terminal: "#0b0d12",
    editor: "#0b0d12",
  },
  {
    id: "ocean",
    label: "Ocean",
    description: "Clear cyan · blue slate",
    accent: "#48c6d6",
    background: "#081116",
    rail: "#0a151c",
    panel: "#0d1a22",
    workspace: "#09141b",
    surface: "#0f1b23",
    surfaceRaised: "#14232c",
    surfaceHover: "#1a2c36",
    border: "#233742",
    input: "#09151b",
    modal: "#111d25",
    terminal: "#071016",
    editor: "#09131a",
  },
  {
    id: "violet",
    label: "Violet",
    description: "Soft purple · dark plum",
    accent: "#b69aff",
    background: "#100d18",
    rail: "#130f1d",
    panel: "#171321",
    workspace: "#120f1b",
    surface: "#181521",
    surfaceRaised: "#201b2a",
    surfaceHover: "#292435",
    border: "#352d43",
    input: "#100d18",
    modal: "#1b1725",
    terminal: "#0d0a15",
    editor: "#100d18",
  },
  {
    id: "forest",
    label: "Forest",
    description: "Fresh green · evergreen",
    accent: "#66d29a",
    background: "#09130e",
    rail: "#0c1711",
    panel: "#101b15",
    workspace: "#0b1510",
    surface: "#111a15",
    surfaceRaised: "#18231c",
    surfaceHover: "#202d24",
    border: "#2b3b30",
    input: "#0a140f",
    modal: "#151f19",
    terminal: "#08110c",
    editor: "#0a140f",
  },
  {
    id: "ember",
    label: "Ember",
    description: "Warm amber · dark cocoa",
    accent: "#f0ad69",
    background: "#151009",
    rail: "#19130c",
    panel: "#1d1710",
    workspace: "#171109",
    surface: "#1c160f",
    surfaceRaised: "#251d14",
    surfaceHover: "#302519",
    border: "#443526",
    input: "#161008",
    modal: "#211a12",
    terminal: "#100c07",
    editor: "#151008",
  },
];

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: "midnight",
  accentColor: "#70aaff",
  uiFont: "inter",
  customUiFont: "",
  codeFont: "cascadia-code",
  customCodeFont: "",
  codeFontSize: 14,
  defaultShell: "",
  shellArgs: "",
  cursorStyle: "block",
  cursorBlink: true,
  scrollback: 5000,
};

export const UI_FONT_OPTIONS: { id: UiFontId; label: string }[] = [
  { id: "system", label: "System default" },
  { id: "segoe", label: "Segoe UI" },
  { id: "inter", label: "Inter" },
  { id: "arial", label: "Arial" },
  { id: "custom", label: "Custom font..." },
];

export const CODE_FONT_OPTIONS: { id: CodeFontId; label: string }[] = [
  { id: "cascadia-code", label: "Cascadia Code" },
  { id: "cascadia-mono", label: "Cascadia Mono" },
  { id: "consolas", label: "Consolas" },
  { id: "jetbrains-mono", label: "JetBrains Mono" },
  { id: "fira-code", label: "Fira Code" },
  { id: "caskaydia-nerd", label: "CaskaydiaCove Nerd Font (oh-my-posh icons)" },
  { id: "jetbrains-nerd", label: "JetBrainsMono Nerd Font (oh-my-posh icons)" },
  { id: "fira-nerd", label: "FiraCode Nerd Font (oh-my-posh icons)" },
  { id: "meslo-nerd", label: "MesloLGS Nerd Font (oh-my-posh icons)" },
  { id: "custom", label: "Custom font..." },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isThemeId(value: unknown): value is ThemeId {
  return THEME_PRESETS.some((theme) => theme.id === value);
}

function isUiFontId(value: unknown): value is UiFontId {
  return UI_FONT_OPTIONS.some((font) => font.id === value);
}

function isCodeFontId(value: unknown): value is CodeFontId {
  return CODE_FONT_OPTIONS.some((font) => font.id === value);
}

function normalizeCustomFont(value: unknown): string {
  if (typeof value !== "string") return "";
  const font = value.trim();
  return font.length <= 80 && /^[A-Za-z0-9 _.-]*$/.test(font) ? font : "";
}

export function normalizeAppearance(value: unknown): AppearanceSettings {
  if (!isRecord(value)) return DEFAULT_APPEARANCE;
  const theme = isThemeId(value.theme) ? value.theme : DEFAULT_APPEARANCE.theme;
  const themeAccent = THEME_PRESETS.find((preset) => preset.id === theme)?.accent
    ?? DEFAULT_APPEARANCE.accentColor;
  const accentColor = typeof value.accentColor === "string" && /^#[\da-f]{6}$/i.test(value.accentColor)
    ? value.accentColor
    : themeAccent;
  const allowedSizes = [12, 13, 14, 15, 16, 18];

  return {
    theme,
    accentColor,
    uiFont: isUiFontId(value.uiFont) ? value.uiFont : DEFAULT_APPEARANCE.uiFont,
    customUiFont: normalizeCustomFont(value.customUiFont),
    codeFont: isCodeFontId(value.codeFont) ? value.codeFont : DEFAULT_APPEARANCE.codeFont,
    customCodeFont: normalizeCustomFont(value.customCodeFont),
    codeFontSize: typeof value.codeFontSize === "number" && allowedSizes.includes(value.codeFontSize)
      ? value.codeFontSize
      : DEFAULT_APPEARANCE.codeFontSize,
    defaultShell: typeof value.defaultShell === "string" && value.defaultShell.length <= 4096 && !/[\u0000-\u001f]/.test(value.defaultShell) ? value.defaultShell : "",
    shellArgs: typeof value.shellArgs === "string" && value.shellArgs.length <= 1024 && !/[\u0000-\u001f]/.test(value.shellArgs) ? value.shellArgs : "",
    cursorStyle: value.cursorStyle === "bar" || value.cursorStyle === "underline" ? value.cursorStyle : "block",
    cursorBlink: typeof value.cursorBlink === "boolean" ? value.cursorBlink : true,
    scrollback: typeof value.scrollback === "number" && [1000, 5000, 10000, 50000].includes(value.scrollback) ? value.scrollback : 5000,
  };
}

export function resolveUiFont(appearance: AppearanceSettings): string {
  switch (appearance.uiFont) {
    case "system":
      return 'system-ui, "Segoe UI", sans-serif';
    case "segoe":
      return '"Segoe UI", Arial, sans-serif';
    case "arial":
      return "Arial, sans-serif";
    case "custom":
      return appearance.customUiFont
        ? `"${appearance.customUiFont}", "Segoe UI", sans-serif`
        : 'Inter, "Segoe UI", sans-serif';
    default:
      return 'Inter, "Segoe UI", sans-serif';
  }
}

const NERD_FALLBACK = '"CaskaydiaCove Nerd Font", "CaskaydiaCove NF", "JetBrainsMono Nerd Font", "FiraCode Nerd Font", "MesloLGS NF", "Symbols Nerd Font Mono"';

export function resolveCodeFont(appearance: AppearanceSettings): string {
  const tail = `${NERD_FALLBACK}, Consolas, monospace`;
  switch (appearance.codeFont) {
    case "cascadia-mono":
      return `"Cascadia Mono", ${tail}`;
    case "consolas":
      return `Consolas, ${NERD_FALLBACK}, "Courier New", monospace`;
    case "jetbrains-mono":
      return `"JetBrains Mono", ${tail}`;
    case "fira-code":
      return `"Fira Code", ${tail}`;
    case "caskaydia-nerd":
      return `"CaskaydiaCove Nerd Font", "CaskaydiaCove NF", ${tail}`;
    case "jetbrains-nerd":
      return `"JetBrainsMono Nerd Font", ${tail}`;
    case "fira-nerd":
      return `"FiraCode Nerd Font", ${tail}`;
    case "meslo-nerd":
      return `"MesloLGS NF", "MesloLGS Nerd Font", ${tail}`;
    case "custom":
      return appearance.customCodeFont
        ? `"${appearance.customCodeFont}", ${tail}`
        : `"Cascadia Code", "Cascadia Mono", ${tail}`;
    default:
      return `"Cascadia Code", "Cascadia Mono", ${tail}`;
  }
}

export function contrastingTextColor(hexColor: string): string {
  const channels = hexColor.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  if (!channels) return "#08111d";
  const [red, green, blue] = channels.slice(1).map((channel) => Number.parseInt(channel, 16) / 255);
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return luminance > 0.56 ? "#10141a" : "#f5f7fb";
}
