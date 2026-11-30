import { useState } from "react";

/** One action at a time, with its error; `busy` names the one running. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (name: string, work: () => unknown) => {
    setBusy(name);
    setError(null);
    try {
      await work();
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

export type Runner = ReturnType<typeof useAction>;
