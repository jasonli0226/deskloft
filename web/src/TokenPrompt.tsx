import { useState, type FormEvent } from "react";
import { useLabStore } from "./store";

/** Asks for the hub token when the hub requires one. */
export function TokenPrompt() {
  const status = useLabStore((s) => s.tokenStatus);
  const submitToken = useLabStore((s) => s.submitToken);
  const [value, setValue] = useState("");

  if (status === "ok") return null;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const token = value.trim();
    if (!token) return;
    setValue("");
    submitToken(token);
  };

  return (
    <div className="token-overlay">
      <form className="token-form" onSubmit={onSubmit}>
        <label htmlFor="hub-token">This hub needs a token</label>
        <input
          id="hub-token"
          type="password"
          autoComplete="off"
          autoFocus
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        {status === "rejected" && (
          <p role="alert">The hub did not accept that token. Check it and try again.</p>
        )}
        <button type="submit" className="alert-btn">
          Connect
        </button>
      </form>
    </div>
  );
}
