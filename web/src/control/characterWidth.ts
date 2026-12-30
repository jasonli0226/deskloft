/**
 * How many cells a character takes. xterm.js counts most emoji as one cell, but tmux as two, so
 * the rest of the line would move. This follows tmux 3.6. Older versions count some joined emoji
 * differently.
 */
import type { IUnicodeVersionProvider } from "@xterm/xterm";

type Width = 0 | 1 | 2;

const NO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}\u1160-\u11ff]$/u;
const EMOJI = /^\p{Emoji_Presentation}$/u;
const EMOJI_MODIFIER_BASE = /^\p{Emoji_Modifier_Base}$/u;
const SKIN_TONE = /^\p{Emoji_Modifier}$/u;
const REGIONAL_INDICATOR = /^\p{Regional_Indicator}$/u;
/** Shows the character before it as an emoji. */
const EMOJI_STYLE = 0xfe0f;
/** Joins the emoji around it into one. */
const JOINER = 0x200d;
/** First and last character of each block with wide characters, besides emoji. */
const WIDE: [number, number][] = [
  [0x1100, 0x115f], [0x2329, 0x232a], [0x2e80, 0x303e], [0x3040, 0xa4cf], [0xa960, 0xa97c],
  [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff01, 0xff60],
  [0xffe0, 0xffe6], [0x16fe0, 0x18dff], [0x1aff0, 0x1b2ff], [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];

/** What the next character has to know about the previous one. */
const PLAIN = 0;
const AFTER_JOINER = 1;
const OPEN_FLAG = 2;
const CAN_TONE = 3;

const widthOf = (properties: number) => ((properties >> 1) & 3) as Width;
const stateOf = (properties: number) => properties >> 3;

/** The number format of xterm.js. */
const pack = (state: number, width: Width, joins: boolean) =>
  (state << 3) | (width << 1) | Number(joins);

function measure(codepoint: number): Width {
  if (codepoint < 0x20 || (codepoint >= 0x7f && codepoint < 0xa0)) return 0;
  if (codepoint < 0x300) return 1;
  const char = String.fromCodePoint(codepoint);
  if (NO_WIDTH.test(char)) return 0;
  const isWide = WIDE.some(([first, last]) => codepoint >= first && codepoint <= last);
  return isWide || EMOJI.test(char) ? 2 : 1;
}

export class CharacterWidths implements IUnicodeVersionProvider {
  readonly version = "tmux";
  private readonly known = new Map<number, Width>();

  wcwidth(codepoint: number): Width {
    if (codepoint >= 0x20 && codepoint < 0x7f) return 1;
    const known = this.known.get(codepoint);
    if (known !== undefined) return known;
    const width = measure(codepoint);
    this.known.set(codepoint, width);
    return width;
  }

  charProperties(codepoint: number, preceding: number): number {
    const width = this.wcwidth(codepoint);
    if (codepoint < 0x300) return pack(PLAIN, width, false);
    const before = widthOf(preceding);
    const state = stateOf(preceding);
    if (before > 0) {
      if (codepoint === EMOJI_STYLE) return pack(state === CAN_TONE ? CAN_TONE : PLAIN, 2, true);
      if (codepoint === JOINER) return pack(AFTER_JOINER, before, true);
      if (width === 0) return pack(state, before, true);
    }
    const char = String.fromCodePoint(codepoint);
    const isFlagPart = REGIONAL_INDICATOR.test(char);
    const isSkinTone = SKIN_TONE.test(char);
    const joins =
      (before === 2 &&
        ((state === AFTER_JOINER && width === 2) || (state === OPEN_FLAG && isFlagPart))) ||
      (before > 0 && state === CAN_TONE && isSkinTone);
    if (joins) return pack(PLAIN, 2, true);
    const nextState = isFlagPart
      ? OPEN_FLAG
      : EMOJI_MODIFIER_BASE.test(char)
        ? CAN_TONE
        : PLAIN;
    return pack(nextState, width, false);
  }
}
