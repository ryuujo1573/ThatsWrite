import { useState } from "react";
import { ArrowRight, ArrowUpRight, Check, Cloud, LockKeyhole, LoaderCircle } from "lucide-react";
import { api, explain, post } from "../client/api.js";
import type { Session } from "../shared/model.js";
import { Avatar, Mark, Privacy, Sheet, ThemeSwitch, Warning, zakoAccountPage } from "./chrome.js";
import { Landscape } from "./Landscape.js";
import "./login.css";

const accounts = [
  ["lin", "林晓"],
  ["chen", "陈舟"],
  ["yan", "颜可"],
] as const;
export function Login({
  session,
  done,
  forward,
  signedOut = false,
  error = "",
}: {
  session: Session;
  done: (data: Session) => void;
  forward: string;
  signedOut?: boolean;
  error?: string;
}) {
  const [identity, pick] = useState("lin");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(error);
  const [privacy, setPrivacy] = useState(false);
  const local = session.login === "local";
  const zako = zakoAccountPage(session.login);
  function loginHint() {
    if (local) return "本地预览 · 选择一个独立测试账号";
    if (signedOut)
      return zako
        ? "已退出文档库。在公共设备上，请同时退出 Zako。"
        : "已退出文档库。在公共设备上，请同时退出站点账号。";
    if (forward) return "登录后将返回这个分享链接。";
    if (session.login === "unavailable") return null;
    return zako ? "首次使用？下一步可免费注册。" : "接下来将前往此站点的登录页。";
  }
  const hint = loginHint();
  async function signIn() {
    setBusy(true);
    setMessage("");
    try {
      if (local) done(await api.local(identity));
      else {
        const result = await post<{ url: string }>("/auth/login");
        if (forward)
          sessionStorage.setItem(
            "tw-destination",
            JSON.stringify({ forward, until: Date.now() + 600000 }),
          );
        location.assign(result.url);
      }
    } catch (err) {
      setMessage(explain(err));
      setBusy(false);
    }
  }
  return (
    <main className="od-login">
      <section className="od-login-inner">
        <header>
          <Mark />
          <ThemeSwitch />
        </header>
        <div className="od-sign">
          <h1>{forward ? "打开共享文档" : "登录文档库"}</h1>
          {hint && <p className="od-support">{hint}</p>}
          {local && (
            <fieldset className="od-identities" aria-label="选择测试账号">
              {accounts.map(([id, name], i) => (
                <label key={id}>
                  <input
                    type="radio"
                    value={id}
                    name="user"
                    checked={identity === id}
                    onChange={() => pick(id)}
                  />
                  <Avatar name={name} index={i} />
                  {name}
                  <span className="od-radio">{identity === id && <Check size={14} />}</span>
                </label>
              ))}
            </fieldset>
          )}
          {message && <Warning>{message}</Warning>}
          {session.login === "unavailable" ? (
            <Warning>此站点尚未配置登录服务，请联系站点管理员。</Warning>
          ) : (
            <button className="od-btn od-primary od-continue" disabled={busy} onClick={signIn}>
              {busy ? (
                <>
                  <LoaderCircle className="od-spin" />
                  正在登录…
                </>
              ) : (
                <>
                  {local ? "进入文档库" : zako ? "使用 Zako 登录" : "使用站点账号登录"}
                  <ArrowRight />
                </>
              )}
            </button>
          )}
          <div className="od-login-hint">
            {local ? (
              <>
                <LockKeyhole size={15} />
                数据保存在本机预览环境，请勿写入敏感信息。
              </>
            ) : (
              <>
                <Cloud size={15} />
                100 MB 免费空间，含正文、素材和历史版本
              </>
            )}
          </div>
        </div>
        <footer>
          {zako ? (
            <a className="od-identity-link" href={zako} target="_blank" rel="noopener noreferrer">
              {signedOut ? "前往退出 Zako" : "Zako 账号管理"}
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          ) : (
            <span>ThatsWrite</span>
          )}
          <button onClick={() => setPrivacy(true)}>隐私与数据</button>
        </footer>
      </section>
      <aside className="od-login-art" aria-hidden="true">
        <div className="od-edition">
          <span>ThatsWrite</span>
          <i />
          工作手记 &nbsp; / &nbsp; 01
        </div>
        <div className="od-art-title">
          <h2>山间来信</h2>
          <p>穿过林子的时候，风把书页翻到了春天。</p>
        </div>
        <Landscape />
      </aside>
      {privacy && (
        <Sheet title="隐私与数据" close={() => setPrivacy(false)}>
          <Privacy />
        </Sheet>
      )}
    </main>
  );
}
