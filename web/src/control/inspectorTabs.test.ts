import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseTab, firstTabs, followTabs, toggleExpanded, visibleTab } from "./inspectorTabs.ts";

const launchDesk = { sessionId: "launch:t1", terminalId: "t1" };
const linked = { sessionId: "claude:a", terminalId: "t1" };
const cleared = { sessionId: "claude:b", terminalId: "t1" };
const watched = { sessionId: "claude:c" };

test("a launch desk opens its Control tab", () => {
  const opened = firstTabs("t1", launchDesk);
  assert.equal(visibleTab(opened, launchDesk, false), "control");
  const other = firstTabs("claude:c", watched);
  assert.equal(visibleTab(other, watched, false), "overview");
  const moved = followTabs(other, "t1", launchDesk);
  assert.equal(visibleTab(moved, launchDesk, false), "control");
});

test("other sessions open as before", () => {
  assert.equal(visibleTab(firstTabs("t1", linked), linked, false), "overview");
  const timeline = chooseTab(firstTabs("claude:c", watched), "timeline");
  const next = followTabs(timeline, "claude:d", { sessionId: "claude:d" });
  assert.equal(visibleTab(next, watched, false), "timeline");
});

test("a visit to a launch desk does not change the tab of the others", () => {
  const timeline = chooseTab(firstTabs("claude:c", watched), "timeline");
  const launched = followTabs(timeline, "t1", launchDesk);
  const back = followTabs(launched, "claude:c", watched);
  assert.equal(visibleTab(back, watched, false), "timeline");
});

test("the tab stays when the link moves to another session", () => {
  const control = toggleExpanded(firstTabs("t1", launchDesk));
  for (const session of [linked, cleared, launchDesk]) {
    const next = followTabs(control, "t1", session);
    assert.equal(next, control);
    assert.equal(visibleTab(next, session, false), "control");
  }
  const overview = chooseTab(control, "overview");
  assert.equal(visibleTab(followTabs(overview, "t1", linked), linked, false), "overview");
  // Even when the terminal goes back to its launch desk, because nobody selected that.
  assert.equal(visibleTab(followTabs(overview, "t1", launchDesk), launchDesk, false), "overview");
});

test("only launched agents have a Control tab", () => {
  const control = chooseTab(firstTabs("t1", linked), "control");
  assert.equal(visibleTab(control, linked, false), "control");
  assert.equal(visibleTab(followTabs(control, "claude:c", watched), watched, false), "overview");
});

test("the Sub-Agents tab needs sub-agents", () => {
  const subagents = chooseTab(firstTabs("claude:c", watched), "subagents");
  assert.equal(visibleTab(subagents, watched, true), "subagents");
  assert.equal(visibleTab(subagents, watched, false), "overview");
});

test("Expand ends with the tab and with the selection", () => {
  const expanded = toggleExpanded(firstTabs("t1", launchDesk));
  assert.equal(expanded.expanded, true);
  assert.equal(toggleExpanded(expanded).expanded, false);
  assert.equal(chooseTab(expanded, "overview").expanded, false);
  assert.equal(followTabs(expanded, "t2", { ...launchDesk, terminalId: "t2" }).expanded, false);
});

test("an agent that was just launched opens its Control tab, also if it is linked already", () => {
  const timeline = chooseTab(firstTabs("claude:c", watched), "timeline");
  assert.equal(visibleTab(followTabs(timeline, "t1", linked, true), linked, false), "control");
  assert.equal(visibleTab(firstTabs("t1", linked, true), linked, false), "control");
});
