import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { loadControlToken } from "./controlApi";
import { useControlStore } from "./controlStore";
import { saferAddress } from "./hubAddress";
import { takeKeys } from "./keyHold";
import { isPossibleToken, waitForQuiet } from "./tokenEntry";

function LocalhostAdvice({ address }: { address: string }) {
  return (
    <div className="control-note">
      <p>
        First open <a href={address}>{address}</a> instead of this page. Another program could
        answer at <code>localhost</code>, and it would then get your token.
      </p>
    </div>
  );
}

/**
 * Takes over the focus of the terminal that was here, so that the keys do not become shortcuts
 * of the loft. The field stays read-only until the user stops typing to the agent.
 */
function useFocusFromTerminal(takesFocus: boolean) {
  const inputRef = useRef<HTMLInputElement>(null);
  const typingRef = useRef<ReturnType<typeof waitForQuiet> | null>(null);
  const [isHeld, setIsHeld] = useState(false);

  // Before the browser handles the next key.
  useLayoutEffect(() => {
    const isTyping = takeKeys();
    if (isTyping || takesFocus) inputRef.current?.focus();
    setIsHeld(isTyping);
  }, []);

  useEffect(() => {
    if (!isHeld) return;
    const typing = waitForQuiet(() => setIsHeld(false));
    typingRef.current = typing;
    return typing.stop;
  }, [isHeld]);

  return { inputRef, isHeld, onKeyDown: () => isHeld && typingRef.current?.keyPressed() };
}

/** Asks for the control token. Shown while the hub refuses control without a valid one. */
export function ControlTokenForm({ takesFocus = false }: { takesFocus?: boolean }) {
  // The dialog and the Control tab can show this form at the same time.
  const inputId = useId();
  const helpId = useId();
  const checking = useControlStore((s) => s.checking);
  const submitToken = useControlStore((s) => s.submitToken);
  const { inputRef, isHeld, onKeyDown } = useFocusFromTerminal(takesFocus);
  const [value, setValue] = useState("");
  const [isImpossible, setIsImpossible] = useState(false);
  const address = saferAddress(window.location);
  const wasRefused = !checking && loadControlToken() !== null;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (isHeld || !value.trim()) return;
    setIsImpossible(!isPossibleToken(value));
    if (!isPossibleToken(value)) return;
    setValue("");
    void submitToken(value);
  };

  return (
    <form className="control-form" onSubmit={onSubmit}>
      {address && <LocalhostAdvice address={address} />}
      <label htmlFor={inputId}>Control token</label>
      <p id={helpId}>
        <code>deskloft hub --control</code> prints the token when it starts, or takes it from{" "}
        <code>DESKLOFT_CONTROL_TOKEN</code>. It is not the hub token.
      </p>
      <div className="control-form-row">
        <input
          ref={inputRef}
          id={inputId}
          type="password"
          autoComplete="off"
          aria-describedby={helpId}
          aria-invalid={wasRefused || isImpossible}
          readOnly={isHeld}
          onKeyDown={onKeyDown}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <button type="submit" className="toolbar-btn" disabled={checking || !value.trim()}>
          {checking ? "Checking…" : "Use token"}
        </button>
      </div>
      {(isImpossible || wasRefused) && (
        <p className="dismiss-error" role="alert">
          {isImpossible
            ? "This is not a control token. It has at least 16 characters and no spaces."
            : "The hub did not accept the token. A generated token changes each time the hub starts."}
        </p>
      )}
    </form>
  );
}
