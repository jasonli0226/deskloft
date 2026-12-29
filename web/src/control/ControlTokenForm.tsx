import { useState, type FormEvent } from "react";
import { loadControlToken } from "./controlApi";
import { useControlStore } from "./controlStore";
import { saferAddress } from "./hubAddress";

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

/** Asks for the control token. Shown while the hub refuses control without a valid one. */
export function ControlTokenForm() {
  const checking = useControlStore((s) => s.checking);
  const submitToken = useControlStore((s) => s.submitToken);
  const [value, setValue] = useState("");
  const address = saferAddress(window.location);
  const wasRefused = !checking && loadControlToken() !== null;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim()) return;
    setValue("");
    void submitToken(value);
  };

  return (
    <form className="control-form" onSubmit={onSubmit}>
      {address && <LocalhostAdvice address={address} />}
      <label htmlFor="control-token">Control token</label>
      <p id="control-token-help">
        <code>deskloft hub --control</code> prints the token when it starts, or takes it from{" "}
        <code>DESKLOFT_CONTROL_TOKEN</code>. It is not the hub token.
      </p>
      <div className="control-form-row">
        <input
          id="control-token"
          type="password"
          autoComplete="off"
          aria-describedby="control-token-help"
          aria-invalid={wasRefused}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <button type="submit" className="toolbar-btn" disabled={checking || !value.trim()}>
          {checking ? "Checking…" : "Use token"}
        </button>
      </div>
      {wasRefused && (
        <p className="dismiss-error" role="alert">
          The hub did not accept the token. A generated token changes each time the hub starts.
        </p>
      )}
    </form>
  );
}
