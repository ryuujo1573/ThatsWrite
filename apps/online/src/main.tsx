import "./ui/base.css";
import { lazy, Suspense, useEffect, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import { api, ApiError, bindAccount, explain, get } from "./client/api.js";
import {
  docLink,
  docPath,
  type ArchiveData,
  type DocData,
  type Entry,
  type Session,
  type User,
} from "./shared/model.js";
import type { PublicAccess } from "./shared/access.js";
import { initializeTheme, Loading, PageError, Sheet, Warning, PageBoundary } from "./ui/chrome.js";
import { Login } from "./ui/Login.js";
import { Home } from "./ui/Home.js";
import { SharingPanel } from "./ui/SharingPanel.js";

const Vault = lazy(() =>
  import("./vault/VaultEditor.js").then((m) => ({ default: m.VaultEditor })),
);
const Restore = lazy(() =>
  import("./vault/VaultRestore.js").then((m) => ({ default: m.VaultRestore })),
);
const DocumentPage = lazy(() =>
  import("./ui/DocumentPage.js").then((m) => ({ default: m.DocumentPage })),
);

const address = /^#\/d\/([0-9a-f]{64})\/([0-9a-f-]{36})(?:\?key=([a-zA-Z0-9_-]{43}))?$/;
const create = /^#\/new\/([0-9a-f-]{36})$/;
function home() {
  location.hash = "#/";
}
function saved(entry: Entry) {
  history.replaceState(null, "", docLink(entry));
}
function recoverDestination() {
  try {
    const key = "tw-destination";
    const item = JSON.parse(sessionStorage.getItem(key) ?? "null");
    sessionStorage.removeItem(key);
    if (
      item &&
      item.until > Date.now() &&
      typeof item.forward === "string" &&
      address.test(item.forward)
    )
      return item.forward as string;
  } catch {
    /* Session storage can be disabled by browser policy. */
  }
  return "";
}
function OpenDocument({ user, hash }: { user: User; hash: string }) {
  const [doc, setDoc] = useState<DocData | ArchiveData | null>(null);
  const [access, setAccess] = useState<PublicAccess | null>(null);
  const [error, warn] = useState("");
  const [retry, reload] = useState(0);
  const [, owner, id, token] = address.exec(hash)!;
  const refDoc = { owner: owner!, id: id! };
  useEffect(() => {
    document.title = "打开文档 · ThatsWrite";
    const controller = new AbortController();
    const { signal } = controller;
    async function open() {
      if (token && !retry) {
        history.replaceState(null, "", docLink(refDoc));
        if (owner !== user.id) {
          try {
            await api.share(refDoc, { type: "redeemLink", token });
          } catch (e) {
            if (!(e instanceof ApiError && e.status === 403)) throw e;
            if (!signal.aborted) warn("这条邀请已失效，你可以申请访问。");
          }
        }
      }
      const summary = await get<Entry>(docPath(refDoc) + "/summary", signal).catch(
        async (error) => {
          if (!(error instanceof ApiError && error.status === 403)) throw error;
          const result = await api.access(refDoc);
          if (!signal.aborted) setAccess(result.access);
          return null;
        },
      );
      if (!summary || signal.aborted) return;
      const result =
        summary.kind === "vault"
          ? await api.vault(refDoc, signal)
          : await api.document(refDoc, signal);
      if (!signal.aborted) setDoc(result);
    }
    void open().catch((err) => {
      if (!signal.aborted) warn(explain(err));
    });
    return () => controller.abort();
  }, [hash, retry, user.id]);
  if (doc)
    return "envelope" in doc ? (
      <Vault refDoc={refDoc} initial={doc} onClose={home} onStored={saved} />
    ) : (
      <DocumentPage initial={doc} user={user} onClose={home} />
    );
  if (access)
    return (
      <Sheet title="申请访问文档" close={home}>
        {error && <Warning>{error}</Warning>}
        <SharingPanel
          doc={refDoc}
          user={user}
          access={access}
          onChange={(next) => {
            if (next.permissions.read) {
              setAccess(null);
              warn("");
              reload((n) => n + 1);
            } else setAccess(next);
          }}
        />
        <div className="od-actions">
          <button className="od-btn" onClick={home}>
            返回文档库
          </button>
        </div>
      </Sheet>
    );
  if (error)
    return <PageError title="暂时无法打开文档" message={error} label="返回文档库" action={home} />;
  return <Loading label="正在检查访问权限" />;
}

export function App() {
  const switching = useRef(false);
  const [closing, close] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [session, change] = useState<Session | null>(null);
  const [error, warn] = useState(
    new URLSearchParams(location.search).get("login") === "failed"
      ? "登录未完成，授权可能已过期，请重新登录。"
      : "",
  );
  const [hash, route] = useState(location.hash);
  const [file, restore] = useState<File | null>(null);
  function ready(data: Session) {
    bindAccount(data.user?.id);
    if (data.user) setSignedOut(false);
    switching.current = false;
    close(false);
    change(data);
  }
  useEffect(() => {
    const navigate = () => {
      if (!switching.current) {
        restore(null);
        route(location.hash);
      }
    };
    window.addEventListener("hashchange", navigate);
    const destination = recoverDestination();
    if (destination && !location.hash) {
      history.replaceState(null, "", destination);
      route(destination);
    }
    if (location.search) history.replaceState(null, "", location.pathname + location.hash);
    void api
      .session()
      .then(ready)
      .catch((err) => warn(explain(err)));
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  function clearAccount(message: string) {
    restore(null);
    ready({ ...session!, user: null, expiresAt: 0, drive: null });
    warn(message);
    history.replaceState(null, "", "/");
    route("");
    document.title = "登录 · ThatsWrite";
  }
  async function logout() {
    if (switching.current) return;
    switching.current = true;
    close(true);
    let message = "";
    try {
      await api.logout();
      setSignedOut(true);
    } catch (e) {
      message = explain(e);
    }
    clearAccount(message);
  }
  if (closing) return <Loading label="正在退出登录" />;
  if (!session)
    return error ? (
      <PageError
        title="暂时无法连接文档库"
        message={error}
        label="重试"
        action={() => location.reload()}
      />
    ) : (
      <Loading />
    );
  if (!session.user)
    return (
      <Login
        session={session}
        done={ready}
        signedOut={signedOut}
        error={error}
        forward={address.test(hash) ? hash : ""}
      />
    );
  const user = session.user;
  const newId = create.exec(hash)?.[1];
  return (
    <PageBoundary key={user.id + hash}>
      <Suspense fallback={<Loading label="正在打开文档" />}>
        {file ? (
          <Restore
            user={user}
            file={file}
            onClose={() => {
              restore(null);
              home();
            }}
            onStored={saved}
          />
        ) : newId ? (
          <Vault
            key={newId}
            refDoc={{ owner: user.id, id: newId }}
            initial={null}
            onClose={home}
            onStored={saved}
          />
        ) : address.test(hash) ? (
          <OpenDocument key={hash} hash={hash} user={user} />
        ) : (
          <Home
            user={user}
            login={session.login}
            logout={logout}
            restore={restore}
            onSessionLost={() => {
              if (!switching.current) clearAccount("登录已过期或账号已切换。请重新登录。");
            }}
          />
        )}
      </Suspense>
    </PageBoundary>
  );
}
initializeTheme();
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});
createRoot(document.getElementById("root")!).render(<App />);
