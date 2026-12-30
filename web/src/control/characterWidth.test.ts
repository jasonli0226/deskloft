import assert from "node:assert/strict";
import { test } from "node:test";
import { CharacterWidths } from "./characterWidth.ts";

/** Cells that xterm.js uses for `text`, as its input handler counts them. */
function cells(text: string): number {
  const widths = new CharacterWidths();
  let previous = 0;
  let total = 0;
  for (const char of text) {
    const properties = widths.charProperties(char.codePointAt(0)!, previous);
    const width = (properties >> 1) & 3;
    const joined = (properties & 1) === 1;
    total += joined ? width - ((previous >> 1) & 3) : width;
    previous = properties;
  }
  return total;
}

test("counts cells like tmux", () => {
  const expected: [string, number][] = [
    ["abc", 3],
    ["é", 1],
    ["e\u0301", 1],
    ["漢字", 4],
    ["한글", 4],
    ["😀", 2],
    ["✅", 2],
    ["⚠", 1],
    ["⚠\ufe0f", 2],
    ["👍🏽", 2],
    ["👩🏽\u200d💻", 2],
    ["☝\ufe0f🏽", 2],
    ["🏽", 2],
    ["😀🏽", 4],
    ["👍🏽🏽", 4],
    ["👩\u200d💻", 2],
    ["🇩🇪", 2],
    ["│─⏺", 3],
  ];
  for (const [text, width] of expected) assert.equal(cells(text), width, text);
});
