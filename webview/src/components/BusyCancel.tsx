import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { host } from '../vscode';

/** Fast requests should not make the button flash. */
const SHOW_AFTER_MS = 400;

export const BusyCancel: React.FC = () => {
  const busy = useSyncExternalStore(host.subscribeBusy, host.isBusy);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setVisible(true), SHOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setVisible(false);
    };
  }, [busy]);

  if (!visible) return null;
  return (
    <button type="button" className="btn btn-sm" title="Stop what is running now" onClick={() => host.cancel()}>
      <span className="spinner spinner-sm" />
      <span>Cancel</span>
    </button>
  );
};
