import { useLayoutEffect } from "react";
import { useThree } from "@react-three/fiber";

/**
 * Stops the scene clock while `frozen`, so that every animation holds its pose. The camera has a
 * clock of its own and still moves.
 */
export function FreezeScene({ frozen }: { frozen: boolean }) {
  const clock = useThree((state) => state.clock);
  // React Three Fiber restarts the clock when the frame loop changes.
  const frameloop = useThree((state) => state.frameloop);

  useLayoutEffect(() => {
    if (!frozen) return;
    clock.stop();
    return () => {
      // `start()` would set the elapsed time to 0, and the poses would jump.
      clock.oldTime = performance.now();
      clock.running = true;
    };
  }, [clock, frameloop, frozen]);

  return null;
}
