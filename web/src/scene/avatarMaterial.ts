import type { AgentKind } from "../types";

export const SKIN_COLOR = "#f9d8c0";
export const SKIN_NOSE_COLOR = "#f3c7a8";
export const SKIN_EAR_INNER_COLOR = "#ebb89b";
export const COLLAR_COLOR = "#f1f5f9";
export const PANTS_COLOR = "#535c6b";
export const SHOE_COLOR = "#464f60";
export const SHOE_SOLE_COLOR = "#303746";

/** Warm soft Pop Mart / Nendoroid vinyl hair shades (sweater carries primary agent accent). */
export const AGENT_HAIR_COLOR: Record<AgentKind, string> = {
  "claude-code": "#8b5a3c",
  codex: "#5c3f30",
  antigravity: "#915f40",
  "pi-agent": "#4b434d",
  jas: "#9c5e3f",
  custom: "#754d36",
};

export const SKIN_MATERIAL = {
  roughness: 0.68,
  metalness: 0,
  clearcoat: 0.02,
  clearcoatRoughness: 0.75,
} as const;

export const HAIR_MATERIAL = {
  roughness: 0.66,
  metalness: 0,
  clearcoat: 0.03,
  clearcoatRoughness: 0.72,
} as const;

export const SWEATER_MATERIAL = {
  roughness: 0.64,
  metalness: 0,
  clearcoat: 0.04,
  clearcoatRoughness: 0.68,
} as const;

export const PANTS_MATERIAL = {
  roughness: 0.74,
  metalness: 0,
  clearcoat: 0.02,
  clearcoatRoughness: 0.75,
} as const;

export const SHOE_MATERIAL = {
  roughness: 0.44,
  metalness: 0.02,
  clearcoat: 0.14,
  clearcoatRoughness: 0.42,
} as const;
