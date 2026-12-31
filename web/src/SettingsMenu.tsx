import type { ReactNode } from "react";
import { useDisclosure } from "./useDisclosure";

/**
 * Settings of the top bar. Without enough space for them, the styles show a button that opens
 * them. They stay mounted, because the alerts work from there.
 */
export function SettingsMenu({ children }: { children: ReactNode }) {
  const { open, toggle, rootRef, buttonRef, onKeyDown } = useDisclosure<HTMLDivElement>();
  return (
    <div className="settings-menu" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        className="icon-pill-btn settings-toggle"
        aria-expanded={open}
        onClick={toggle}
      >
        Settings ▾
      </button>
      <div className={`settings-items${open ? " open" : ""}`}>{children}</div>
    </div>
  );
}
