export type TimeOfDayMode = "auto" | "day" | "evening";
export type ResolvedTheme = "day" | "evening";

export function resolveTheme(mode: TimeOfDayMode, now = new Date()): ResolvedTheme {
  if (mode !== "auto") return mode;
  const hour = now.getHours();
  return hour >= 6 && hour < 18 ? "day" : "evening";
}

export interface SceneLightingPalette {
  theme: ResolvedTheme;
  bgColor: string;
  ambientColor: string;
  ambientIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  sunColor: string;
  sunIntensity: number;
  sunPosition: [number, number, number];
  fillColor: string;
  fillIntensity: number;
  floorColor: string;
  gridCell: string;
  gridSection: string;
  rugColor: string;
  loungeRugColor: string;
  wallColor: string;
  leftWallColor: string;
  contactShadowOpacity: number;
  warmLampIntensity: number;
  screenBoost: number;
}

export const LIGHTING_PALETTES: Record<ResolvedTheme, SceneLightingPalette> = {
  day: {
    theme: "day",
    bgColor: "#d8e6f3",
    ambientColor: "#ffffff",
    ambientIntensity: 0.82,
    hemiSky: "#ffffff",
    hemiGround: "#d6c5b3",
    hemiIntensity: 0.88,
    sunColor: "#fff8eb",
    sunIntensity: 1.35,
    sunPosition: [-6, 11, 7],
    fillColor: "#dbeafe",
    fillIntensity: 0.45,
    floorColor: "#f1ebe3",
    gridCell: "#ded4c8",
    gridSection: "#cfc2b3",
    rugColor: "#e2e8f0",
    loungeRugColor: "#cbd5e1",
    wallColor: "#edf2f7",
    leftWallColor: "#e8eef5",
    contactShadowOpacity: 0.3,
    warmLampIntensity: 0,
    screenBoost: 1.0,
  },
  evening: {
    theme: "evening",
    bgColor: "#0c1324",
    ambientColor: "#93b4e8",
    ambientIntensity: 0.42,
    hemiSky: "#3b5998",
    hemiGround: "#1e1b2e",
    hemiIntensity: 0.48,
    sunColor: "#8fb3ff",
    sunIntensity: 0.55,
    sunPosition: [-7, 9, 5],
    fillColor: "#fbbf24",
    fillIntensity: 0.32,
    floorColor: "#262a38",
    gridCell: "#32384a",
    gridSection: "#3e465c",
    rugColor: "#2d3548",
    loungeRugColor: "#272f42",
    wallColor: "#252c3f",
    leftWallColor: "#22293b",
    contactShadowOpacity: 0.45,
    warmLampIntensity: 5.5,
    screenBoost: 1.35,
  },
};
