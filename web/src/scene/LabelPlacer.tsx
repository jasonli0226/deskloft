import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { placeLabels, type Offset, type PlacedLabel, type Viewport } from "./labelPlacement.ts";

/** Smaller movements of an agent on the screen do not need new places. */
const MIN_MOVE_PX = 0.25;
/** A shorter pole would only be a speck between the label and its agent. */
const MIN_POLE_PX = 6;
const NO_OFFSET: Offset = { x: 0, y: 0 };

const point = new THREE.Vector3();

/** One label on the screen. It changes in every frame, so React does not know its place. */
class LabelEntry {
  readonly label: PlacedLabel;
  /** Connects a label that moved up with its agent. It is below all labels. */
  readonly pole: HTMLDivElement | null;
  offset = NO_OFFSET;
  inView = false;

  constructor(
    id: string,
    desk: string,
    fixed: boolean,
    private readonly placer: Placer
  ) {
    this.label = { id, desk, fixed, x: 0, y: 0, width: 0, height: 0 };
    this.pole = fixed ? null : document.createElement("div");
    if (this.pole) this.pole.className = "desk-label-pole";
  }

  resize(width: number, height: number) {
    this.label.width = width;
    this.label.height = height;
    this.placer.changed = true;
  }

  /** `calculatePosition` of `Html`, which calls it in every frame. */
  readonly position = (
    anchor: THREE.Object3D,
    camera: THREE.Camera,
    size: Viewport
  ): [number, number] => {
    point.setFromMatrixPosition(anchor.matrixWorld).project(camera);
    const x = ((point.x + 1) * size.width) / 2;
    const y = ((1 - point.y) * size.height) / 2;
    const inView = point.z < 1;
    const { label } = this;
    if (
      inView !== this.inView ||
      Math.abs(x - label.x) > MIN_MOVE_PX ||
      Math.abs(y - label.y) > MIN_MOVE_PX
    ) {
      label.x = x;
      label.y = y;
      this.inView = inView;
      this.placer.changed = true;
    }
    this.drawPole(x, y);
    return [x + this.offset.x, y + this.offset.y];
  };

  private drawPole(x: number, y: number) {
    if (!this.pole) return;
    const length = this.inView ? -this.offset.y : 0;
    const transform =
      length < MIN_POLE_PX ? "scale(0)" : `translate(${x}px, ${y - length}px) scaleY(${length})`;
    if (this.pole.style.transform !== transform) this.pole.style.transform = transform;
  }
}

/** Finds places for all labels together, but only after one of them changed. */
class Placer {
  changed = false;
  private readonly entries = new Set<LabelEntry>();

  add(entry: LabelEntry) {
    this.entries.add(entry);
    this.changed = true;
  }

  remove(entry: LabelEntry) {
    this.entries.delete(entry);
    this.changed = true;
  }

  update(viewport: Viewport) {
    if (!this.changed) return;
    this.changed = false;
    const shown = [...this.entries].filter((entry) => entry.inView && entry.label.width > 0);
    const offsets = placeLabels(
      shown.map((entry) => entry.label),
      viewport
    );
    for (const entry of shown) entry.offset = offsets.get(entry.label.id) ?? NO_OFFSET;
  }
}

const PlacerContext = createContext<Placer | null>(null);

/** Keeps the labels in it from covering each other. */
export function LabelPlacer({ children }: { children: ReactNode }) {
  const placer = useMemo(() => new Placer(), []);
  const size = useThree((state) => state.size);
  useEffect(() => {
    placer.changed = true;
  }, [placer, size]);
  useFrame(() => placer.update(size));
  return <PlacerContext.Provider value={placer}>{children}</PlacerContext.Provider>;
}

interface PlacedLabelOptions {
  id: string;
  desk: string;
  /** Whether the other labels make way for this one. */
  fixed: boolean;
  element: HTMLElement | null;
  /** Holds the labels and the poles. */
  parent: HTMLElement;
  color: string;
}

/** Returns `calculatePosition` for the `Html` of a label. */
export function usePlacedLabel(options: PlacedLabelOptions): LabelEntry["position"] {
  const { id, desk, fixed, element, parent, color } = options;
  const placer = useContext(PlacerContext);
  if (!placer) throw new Error("Desk labels need a LabelPlacer");
  const entry = useMemo(() => new LabelEntry(id, desk, fixed, placer), [id, desk, fixed, placer]);

  useEffect(() => {
    placer.add(entry);
    if (entry.pole) parent.appendChild(entry.pole);
    return () => {
      placer.remove(entry);
      entry.pole?.remove();
    };
  }, [placer, entry, parent]);

  useEffect(() => {
    if (entry.pole) entry.pole.style.background = color;
  }, [entry, color]);

  // The observer reports the size after a layout, so that no frame has to ask for it.
  useEffect(() => {
    if (!element) return;
    const observer = new ResizeObserver(([{ borderBoxSize }]) =>
      entry.resize(borderBoxSize[0].inlineSize, borderBoxSize[0].blockSize)
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [entry, element]);

  return entry.position;
}
