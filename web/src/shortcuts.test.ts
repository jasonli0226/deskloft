import assert from "node:assert/strict";
import { test } from "node:test";
import {
  handleLoftShortcut,
  isInteractiveControlTarget,
  isTextEntryTarget,
  type LoftShortcutActions,
} from "./shortcuts.ts";

interface FakeElementOptions {
  attrs?: Record<string, string>;
  isContentEditable?: boolean;
  parentElement?: FakeElement | null;
}

class FakeElement extends EventTarget {
  readonly tagName: string;
  readonly isContentEditable?: boolean;
  readonly parentElement: FakeElement | null;
  private readonly attrs: Record<string, string>;

  constructor(tagName: string, options: FakeElementOptions = {}) {
    super();
    this.tagName = tagName;
    this.attrs = options.attrs ?? {};
    this.isContentEditable = options.isContentEditable;
    this.parentElement = options.parentElement ?? null;
  }

  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, name)
      ? this.attrs[name]
      : null;
  }
}

function keydown(
  target: EventTarget | null,
  init: { key: string; code?: string; metaKey?: boolean; ctrlKey?: boolean }
) {
  let defaultPrevented = false;
  return {
    event: {
      target,
      key: init.key,
      code: init.code ?? (init.key === " " ? "Space" : init.key),
      metaKey: init.metaKey ?? false,
      ctrlKey: init.ctrlKey ?? false,
      preventDefault: () => {
        defaultPrevented = true;
      },
    },
    isDefaultPrevented: () => defaultPrevented,
  };
}

function createHarness(overrides: Partial<LoftShortcutActions> = {}) {
  const calls: string[] = [];
  let selected: string | null = "desk-1";
  const actions: LoftShortcutActions = {
    isDialogOpen: false,
    hasUrgent: true,
    jumpToNextUrgent: () => {
      selected = "urgent-1";
      calls.push("jumpToNextUrgent");
    },
    resetCamera: () => {
      selected = null;
      calls.push("resetCamera");
    },
    toggleHud: () => calls.push("toggleHud"),
    stepSelected: (delta) => calls.push(`step:${delta}`),
    selectDesk: (idx) => calls.push(`desk:${idx}`),
    ...overrides,
  };
  return { actions, calls, getSelected: () => selected };
}

test("Space on a focused button does not prevent default or jump while an urgent session exists", () => {
  const button = new FakeElement("BUTTON");
  const { actions, calls, getSelected } = createHarness({ hasUrgent: true });
  const { event, isDefaultPrevented } = keydown(button, { key: " ", code: "Space" });

  handleLoftShortcut(event, actions);

  assert.equal(isDefaultPrevented(), false);
  assert.equal(getSelected(), "desk-1");
  assert.deepEqual(calls, []);
});

test("Space on page body jumps to the next urgent session and prevents default", () => {
  const body = new FakeElement("BODY");
  const { actions, calls, getSelected } = createHarness({ hasUrgent: true });
  const { event, isDefaultPrevented } = keydown(body, { key: " ", code: "Space" });

  handleLoftShortcut(event, actions);

  assert.equal(isDefaultPrevented(), true);
  assert.equal(getSelected(), "urgent-1");
  assert.deepEqual(calls, ["jumpToNextUrgent"]);
});

test("single-key shortcuts ignore interactive controls, ARIA roles, links with href, and contenteditable", () => {
  const button = new FakeElement("BUTTON");
  const controls: [string, FakeElement][] = [
    ["button", button],
    ["nested span in button", new FakeElement("SPAN", { parentElement: button })],
    ["a[href]", new FakeElement("A", { attrs: { href: "https://example.com" } })],
    ["select", new FakeElement("SELECT")],
    ["summary", new FakeElement("SUMMARY")],
    ["role=button", new FakeElement("DIV", { attrs: { role: "button" } })],
    ["role=tab", new FakeElement("DIV", { attrs: { role: "tab" } })],
    ["role=switch", new FakeElement("DIV", { attrs: { role: "switch" } })],
    ["role=menuitem", new FakeElement("DIV", { attrs: { role: "menuitem" } })],
    ["contenteditable attr", new FakeElement("DIV", { attrs: { contenteditable: "true" } })],
    ["contenteditable empty", new FakeElement("DIV", { attrs: { contenteditable: "" } })],
    ["isContentEditable", new FakeElement("DIV", { isContentEditable: true })],
  ];

  for (const [label, target] of controls) {
    const { actions, calls } = createHarness({ hasUrgent: true });
    for (const init of [
      { key: " ", code: "Space" },
      { key: "h" },
      { key: "H" },
      { key: "[" },
      { key: "]" },
      { key: "1" },
      { key: "9" },
      { key: "0" },
    ]) {
      const { event, isDefaultPrevented } = keydown(target, init);
      handleLoftShortcut(event, actions);
      assert.equal(isDefaultPrevented(), false, `${label} with ${init.key}`);
    }
    assert.deepEqual(calls, [], label);
  }
});

test("Escape stays global on interactive controls but still skips text inputs", () => {
  for (const target of [
    new FakeElement("BUTTON"),
    new FakeElement("A", { attrs: { href: "#top" } }),
    new FakeElement("DIV", { attrs: { role: "tab" } }),
    new FakeElement("BODY"),
  ]) {
    const { actions, calls } = createHarness();
    handleLoftShortcut(keydown(target, { key: "Escape" }).event, actions);
    assert.deepEqual(calls, ["resetCamera"], target.tagName);
  }

  for (const target of [
    new FakeElement("INPUT"),
    new FakeElement("TEXTAREA"),
    new FakeElement("DIV", { attrs: { contenteditable: "true" } }),
  ]) {
    const { actions, calls } = createHarness();
    handleLoftShortcut(keydown(target, { key: "Escape" }).event, actions);
    assert.deepEqual(calls, [], target.tagName);
  }
});

test("non-interactive targets still trigger loft shortcuts", () => {
  const anchorWithoutHref = new FakeElement("A");
  const nonEditableChild = new FakeElement("DIV", {
    attrs: { contenteditable: "false" },
    parentElement: new FakeElement("DIV", { attrs: { contenteditable: "true" } }),
  });
  assert.equal(isInteractiveControlTarget(anchorWithoutHref), false);
  assert.equal(isTextEntryTarget(nonEditableChild), false);

  const { actions, calls } = createHarness({ hasUrgent: false });
  handleLoftShortcut(keydown(anchorWithoutHref, { key: "h" }).event, actions);
  handleLoftShortcut(keydown(nonEditableChild, { key: "[" }).event, actions);
  handleLoftShortcut(keydown(nonEditableChild, { key: "]" }).event, actions);
  handleLoftShortcut(keydown(nonEditableChild, { key: "2" }).event, actions);
  handleLoftShortcut(keydown(nonEditableChild, { key: "0" }).event, actions);
  assert.deepEqual(calls, ["toggleHud", "step:-1", "step:1", "desk:1", "resetCamera"]);
});
