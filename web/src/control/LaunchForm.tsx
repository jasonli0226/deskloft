import { useEffect, useRef, type FormEvent } from "react";
import { AGENT_KIND_LABEL } from "../inspector/inspectorData";
import { AGENT_ACCENT, type AgentKind } from "../types";
import type { LaunchChoice } from "./launchState";
import { useLaunchStore } from "./launchStore";

interface AgentChoiceProps {
  agents: AgentKind[];
  chosen: AgentKind;
  onChoose: (kind: AgentKind) => void;
}

function AgentChoice({ agents, chosen, onChoose }: AgentChoiceProps) {
  const isLaunching = useLaunchStore((s) => s.isLaunching);
  return (
    <fieldset className="launch-agents" disabled={isLaunching}>
      <legend>Agent</legend>
      {agents.map((kind) => (
        <label key={kind}>
          <input
            type="radio"
            name="launch-agent"
            checked={kind === chosen}
            onChange={() => onChoose(kind)}
          />
          <span className="dot" style={{ background: AGENT_ACCENT[kind] }} />
          {AGENT_KIND_LABEL[kind]}
        </label>
      ))}
    </fieldset>
  );
}

interface LaunchFormProps {
  agents: AgentKind[];
  recentFolders: string[];
  /** What to show until the user changes it. */
  initial: LaunchChoice;
}

/** Chooses an agent and a folder. The input lives in the store, so it survives other views. */
export function LaunchForm({ agents, recentFolders, initial }: LaunchFormProps) {
  const { draft, isLaunching, error, edit, launch } = useLaunchStore();
  const folderRef = useRef<HTMLInputElement>(null);
  const known = draft ?? initial;
  const choice = agents.includes(known.kind) ? known : { ...known, kind: initial.kind };
  const folder = choice.folder.trim();

  // From now on, a new answer of the hub does not change what the user sees.
  useEffect(() => edit(choice), []);
  useEffect(() => {
    if (error) folderRef.current?.focus();
  }, [error]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (folder) void launch(choice);
  };

  return (
    <form className="control-form" onSubmit={onSubmit}>
      <AgentChoice
        agents={agents}
        chosen={choice.kind}
        onChoose={(kind) => edit({ ...choice, kind })}
      />
      <label htmlFor="launch-folder">Folder</label>
      <div className="control-form-row">
        <input
          ref={folderRef}
          id="launch-folder"
          type="text"
          list="launch-folders"
          placeholder="~/projects/my-repo"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          aria-describedby="launch-folder-help"
          readOnly={isLaunching}
          value={choice.folder}
          onChange={(event) => edit({ ...choice, folder: event.target.value })}
          onBlur={() => edit({ ...choice, folder })}
        />
      </div>
      <datalist id="launch-folders">
        {recentFolders.map((recent) => (
          <option key={recent} value={recent} />
        ))}
      </datalist>
      <p id="launch-folder-help">
        {folder ? (
          <>
            The agent starts in <code>{folder}</code>
          </>
        ) : (
          <>
            Enter a full path, or one that starts with <code>~/</code>.
          </>
        )}
      </p>
      {error && (
        <p className="dismiss-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="launch-submit" disabled={isLaunching || !folder}>
        {isLaunching ? "Launching…" : "Launch agent"}
      </button>
    </form>
  );
}
