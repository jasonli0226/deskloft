import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Html } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import type { DeskLabelModel } from "./deskLabelModel";

/** Urgent labels lie on top of the others. The loft is a stacking context of its own. */
const Z_RANGE: [number, number] = [100, 0];
const URGENT_Z_RANGE: [number, number] = [200, 101];
/** The canvas would take these for a click or a drag in the scene behind the label. */
const POINTER_EVENTS = ["pointerdown", "pointerup", "click"] as const;

interface DeskLabelProps {
  label: DeskLabelModel;
  /** The whole name, because the label can cut it. */
  tooltip?: string;
  accentColor: string;
  stateColor: string;
  urgent?: boolean;
  position: [number, number, number];
  onSelect: () => void;
}

/** Label above a desk. HTML keeps its text at the same size at any distance. */
export function DeskLabel({
  label,
  tooltip,
  accentColor,
  stateColor,
  urgent = false,
  position,
  onSelect,
}: DeskLabelProps) {
  // `Html` has a React root of its own and fills it later, so a ref would still be empty.
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  // Without a fixed parent, `Html` moves to another one once the canvas has its events, and the
  // first label stays empty.
  const canvas = useThree((state) => state.gl.domElement);
  const parent = useMemo(() => ({ current: canvas.parentElement as HTMLElement }), [canvas]);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (!element) return;
    const onPointer = (event: Event) => {
      event.stopPropagation();
      if (event.type === "click") onSelectRef.current();
    };
    for (const type of POINTER_EVENTS) element.addEventListener(type, onPointer);
    return () => {
      for (const type of POINTER_EVENTS) element.removeEventListener(type, onPointer);
    };
  }, [element]);

  const { title, task, status, activity } = label;
  const size = title ? "" : task ? " desk-label-short" : " desk-label-dot";
  const colors = { "--accent": accentColor, "--state": stateColor } as CSSProperties;
  return (
    <Html position={position} portal={parent} zIndexRange={urgent ? URGENT_Z_RANGE : Z_RANGE}>
      <div
        ref={setElement}
        className={`desk-label${urgent ? " desk-label-urgent" : ""}${size}`}
        style={colors}
        title={tooltip}
      >
        <div className="desk-label-main">
          <span className="desk-label-kind" />
          {title && <span className="desk-label-title">{title}</span>}
          {!title && task && <span className="desk-label-task">{task}</span>}
          {status && <span className="desk-label-status">{status}</span>}
        </div>
        {title && task && <div className="desk-label-task">{task}</div>}
        {activity && <div className="desk-label-activity">{activity}</div>}
      </div>
    </Html>
  );
}
