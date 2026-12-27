import { useEffect, useState } from "react";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import type { Entry, User } from "../shared/model";
import { VaultWorkspaceView } from "./VaultEditor";
import { inspectVaultBackup, type Inspection } from "./vault-backup";
import "./vault.css";

type Props = {
  file: File;
  user: User;
  onClose: () => void;
  onStored: (entry: Entry) => void;
};

export function VaultRestore({ file, user, onClose, onStored }: Props) {
  const [result, setResult] = useState<Inspection | null>(null);
  const owner = user.id;
  useEffect(() => {
    let active = true;
    // StrictMode can retire the first effect before it needs to read a large file.
    void Promise.resolve().then(async () => {
      if (!active) return;
      const next = await inspectVaultBackup(file, owner);
      if (active) setResult(next);
    });
    return () => {
      active = false;
    };
  }, [file, owner]);

  const current = result?.file === file && result.owner === owner ? result : null;
  if (current && "source" in current) {
    return (
      <VaultWorkspaceView
        key={current.refDoc.id}
        refDoc={current.refDoc}
        initial={null}
        source={current.source}
        onClose={onClose}
        onStored={onStored}
      />
    );
  }

  return (
    <main className="ov-root" translate="no">
      <div className="ov-scroll">
        <section className="ov-panel">
          <span className="ov-emblem">
            <ShieldCheck />
          </span>
          <h1>恢复私密文档</h1>
          {current ? (
            <div role="alert" className="ov-alert">
              {current.error}
            </div>
          ) : (
            <p role="status">正在本机检查备份文件…</p>
          )}
          <button className="od-btn" onClick={onClose}>
            <ArrowLeft />
            返回文档库
          </button>
        </section>
      </div>
    </main>
  );
}
