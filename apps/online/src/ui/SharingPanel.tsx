import { Check, ChevronDown, Copy, Link2, LockKeyhole, RefreshCw, UserPlus } from "lucide-react";
import { type ComponentProps, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { api, explain } from "../client/api.js";
import {
  capabilities,
  roles,
  type AccessMember,
  type AccessSettings,
  type Capability,
  type LinkRole,
  type MemberRole,
  type PublicAccess,
  type RequestRole,
  type Role,
} from "../shared/access.js";
import {
  docLink,
  type DocRef,
  type ShareAction,
  type ShareResult,
  type User,
} from "../shared/model.js";
import "./sharing.css";

export interface SharingPanelProps {
  doc: DocRef;
  user: User;
  access: PublicAccess;
  onChange: (access: PublicAccess) => void;
}

type Submit = (action: ShareAction, message: string) => Promise<boolean>;
type Section = "成员" | "邀请" | "申请" | "设置";
const labels: Record<Role, string> = {
  owner: "所有者",
  manager: "管理员",
  editor: "可编辑",
  commenter: "可评论",
  viewer: "可查看",
};
const feature: Record<Capability, string> = {
  copy: "复制内容",
  comment: "发表评论",
  export: "导出文档",
  print: "打印",
  download: "下载附件",
  history: "查看历史版本",
  share: "分享文档",
};
const inviteRoles: LinkRole[] = ["viewer", "commenter", "editor"];
const memberRoles: MemberRole[] = [...inviteRoles, "manager"];
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

function Picker(props: ComponentProps<"select">) {
  return (
    <span className="od-share-select">
      <select className="od-input" {...props} />
      <ChevronDown aria-hidden="true" />
    </span>
  );
}

function RolePicker<T extends Role>({
  name,
  values,
  value,
  onChange,
}: {
  name: string;
  values: readonly T[];
  value: T;
  onChange: (role: T) => void;
}) {
  return (
    <Picker
      aria-label={name}
      value={value}
      onChange={(event) => {
        const choice = values.find((role) => role === event.currentTarget.value);
        if (choice) onChange(choice);
      }}
    >
      {values.map((role) => (
        <option key={role} value={role}>
          {labels[role]}
        </option>
      ))}
    </Picker>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<"idle" | "pending" | "done" | "manual">("idle");
  async function copy() {
    setStatus("pending");
    try {
      await navigator.clipboard.writeText(value);
      setStatus("done");
    } catch {
      input.current?.focus();
      input.current?.select();
      setStatus("manual");
    }
  }
  return (
    <div className="od-share-stack">
      <div className="od-share-copy">
        <input
          ref={input}
          className="od-input"
          aria-label={label}
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button
          type="button"
          className="od-btn"
          onClick={copy}
          disabled={status === "pending"}
          aria-label={"复制" + label}
        >
          {status === "done" ? <Check /> : <Copy />}
          <span aria-live="polite">{status === "done" ? "已复制" : "复制"}</span>
        </button>
      </div>
      {status === "manual" && <small role="status">无法自动复制，请手动复制已选内容。</small>}
    </div>
  );
}

function Confirm({
  label,
  warning,
  onConfirm,
}: {
  label: string;
  warning: string;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className="od-btn od-share-danger" onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  return (
    <div className="od-share-confirm">
      <span>{warning}</span>
      <div className="od-share-actions">
        <button type="button" className="od-btn" onClick={() => setOpen(false)}>
          取消
        </button>
        <button type="button" className="od-btn od-share-danger" onClick={onConfirm}>
          确认{label}
        </button>
      </div>
    </div>
  );
}

function Identity({ name, userId }: { name: string; userId: string }) {
  return (
    <div className="od-share-stack">
      <strong>
        <bdi>{name}</bdi>
      </strong>
      <small className="od-share-id">{userId}</small>
    </div>
  );
}

function MemberRow({
  member,
  user,
  access,
  submit,
}: {
  member: AccessMember;
  user: User;
  access: PublicAccess;
  submit: Submit;
}) {
  const [role, setRole] = useState(member.role);
  const owner = access.permissions.role === "owner";
  const editable =
    user.id !== member.userId && member.role !== "owner" && (owner || member.role !== "manager");
  return (
    <li>
      <Identity {...member} />
      <div className="od-share-actions">
        {editable && access.permissions.share ? (
          <>
            <RolePicker
              name={member.name + "的权限"}
              values={owner ? memberRoles : inviteRoles}
              value={role}
              onChange={setRole}
            />
            {role !== member.role && role !== "owner" && (
              <button
                className="od-btn od-primary"
                type="button"
                onClick={() =>
                  submit({ type: "grant", userId: member.userId, role }, "成员权限已更新")
                }
              >
                保存
              </button>
            )}
          </>
        ) : (
          <small>
            {labels[member.role]}
            {member.userId === user.id && "（我）"}
          </small>
        )}
        {editable && (
          <Confirm
            label="移除"
            warning="移除后，该账号将无法通过现有邀请重新加入。"
            onConfirm={() => submit({ type: "remove", userId: member.userId }, "已移除成员")}
          />
        )}
      </div>
    </li>
  );
}

function Members({ access, user, doc, submit }: SharingPanelProps & { submit: Submit }) {
  const [account, setAccount] = useState("");
  const [role, setRole] = useState<MemberRole>("viewer");
  const [error, setError] = useState("");
  const { permissions: can, members } = access;
  return (
    <>
      {can.share && (
        <form
          className="od-share-stack"
          onSubmit={async (event) => {
            event.preventDefault();
            const userId = account.trim();
            if (!/^[0-9a-f]{64}$/.test(userId))
              return setError("请输入完整的 64 位账号 ID，仅含数字和小写 a 至 f。");
            if (
              userId === doc.owner ||
              userId === user.id ||
              members.some((member) => member.userId === userId)
            ) {
              return setError("该账号已有权限，请在成员列表中查看。");
            }
            setError("");
            if (await submit({ type: "grant", userId, role }, "已添加成员")) {
              setAccount("");
              setRole("viewer");
            }
          }}
        >
          <label className="od-share-stack">
            指定账号
            <input
              className="od-input"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={!!error}
              placeholder="粘贴对方的完整账号 ID"
              value={account}
              onChange={(e) => {
                setAccount(e.target.value);
                setError("");
              }}
            />
          </label>
          {error && (
            <small className="od-share-danger" role="alert">
              {error}
            </small>
          )}
          <div className="od-share-actions">
            <RolePicker
              name="新成员权限"
              value={role}
              values={can.role === "owner" ? memberRoles : inviteRoles}
              onChange={setRole}
            />
            <button className="od-btn od-primary" type="submit" disabled={!account.trim()}>
              <UserPlus />
              添加成员
            </button>
          </div>
        </form>
      )}
      <div className="od-share-stack">
        <strong>协作者 · {members.length}</strong>
        {members.length ? (
          <ul>
            {members.map((member) => (
              <MemberRow
                key={member.userId + ":" + member.role}
                member={member}
                user={user}
                access={access}
                submit={submit}
              />
            ))}
          </ul>
        ) : (
          <small>仅所有者可以访问这份文档。</small>
        )}
      </div>
    </>
  );
}

function Requests({ access, submit }: { access: PublicAccess; submit: Submit }) {
  return access.requests.length ? (
    <ul>
      {access.requests.map((item) => {
        const { userId, role, createdAt } = item;
        const review = (approve: boolean) =>
          submit(
            { type: "review", userId, role, createdAt, approve },
            approve ? "已批准申请" : "已拒绝申请",
          );
        return (
          <li key={userId}>
            <Identity {...item} />
            <small>
              {date.format(createdAt)} · 申请{role === "editor" ? "编辑" : "访问"}
            </small>
            {item.reason && <p>{item.reason}</p>}
            <div className="od-share-actions">
              <button type="button" className="od-btn" onClick={() => review(false)}>
                拒绝
              </button>
              {access.permissions.share && (
                <button type="button" className="od-btn od-primary" onClick={() => review(true)}>
                  批准申请
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  ) : (
    <small>暂无待处理的申请。</small>
  );
}

function RequestForm({
  access,
  user,
  submit,
}: {
  access: PublicAccess;
  user: User;
  submit: Submit;
}) {
  const { permissions: can } = access;
  const [role, setRole] = useState<RequestRole>(can.requestAccess ? "viewer" : "editor");
  const [reason, setReason] = useState("");
  const pending = access.requests.find((item) => item.userId === user.id);
  if (pending)
    return (
      <div className="od-share-stack" role="status">
        <strong>{pending.role === "viewer" ? "访问" : "编辑"}申请已提交</strong>
        <small>等待管理员审批 · {date.format(pending.createdAt)}</small>
      </div>
    );
  if (can.role === "owner" && !can.manageSettings)
    return <small>个人高密文档仅限自己访问，无法分享。</small>;
  if (!can.requestAccess && !can.requestEdit)
    return <small>{can.read ? "当前没有可申请的权限。" : "暂无访问权限，文档未开放申请。"}</small>;
  return (
    <form
      className="od-share-stack"
      onSubmit={(event) => {
        event.preventDefault();
        void submit({ type: "request", role, reason: reason.trim() }, "申请已提交");
      }}
    >
      <strong>{can.read ? "申请编辑权限" : "申请文档权限"}</strong>
      {can.requestAccess && can.requestEdit && (
        <Picker
          aria-label="申请权限"
          value={role}
          onChange={(event) => setRole(event.target.value === "viewer" ? "viewer" : "editor")}
        >
          <option value="viewer">申请访问</option>
          <option value="editor">申请编辑</option>
        </Picker>
      )}
      <textarea
        className="od-input"
        rows={3}
        aria-label="申请理由"
        maxLength={500}
        placeholder="向管理员说明用途（选填）"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      <button type="submit" className="od-btn od-primary">
        提交申请
      </button>
    </form>
  );
}

function Settings({ settings, submit }: { settings: AccessSettings; submit: Submit }) {
  const change = (patch: Partial<AccessSettings>) =>
    submit({ type: "settings", patch }, "权限设置已更新");
  if (settings.privateOnly)
    return (
      <div className="od-share-stack">
        <strong>仅自己可见</strong>
        <small>重新开放协作后，之前的成员与邀请不会恢复。</small>
        <button type="button" className="od-btn" onClick={() => change({ privateOnly: false })}>
          允许协作
        </button>
      </div>
    );
  return (
    <div className="od-share-stack">
      <strong>执行操作所需的最低角色</strong>
      <small>
        分享文档允许转发普通链接。授权新成员还需管理权限。收紧分享限制会撤销失去邀请权的管理员签发的链接。
      </small>
      {capabilities.map((key) => (
        <div className="od-share-setting" key={key}>
          {feature[key]}
          <RolePicker
            name={feature[key]}
            values={roles}
            value={settings[key]}
            onChange={(role) => change({ [key]: role })}
          />
        </div>
      ))}
      <label className="od-share-check">
        <input
          type="checkbox"
          checked={settings.allowRequests}
          onChange={(event) => change({ allowRequests: event.target.checked })}
        />
        允许访问和编辑申请
      </label>
      <small>关闭申请将清空待审记录。</small>
      <Confirm
        label="设为仅自己可见"
        warning="将移除所有协作者，撤销全部邀请并清空申请。重新开放时不会恢复。"
        onConfirm={() => change({ privateOnly: true })}
      />
    </div>
  );
}

function Invitations({
  access,
  submit,
  secret,
}: {
  access: PublicAccess;
  submit: Submit;
  secret: { url: string; id: string } | null;
}) {
  const [role, setRole] = useState<LinkRole>("viewer");
  const [days, setDays] = useState(7);
  const [now, setNow] = useState(Date.now);
  const active = access.links.filter((link) => link.expiresAt > now);
  const expiry = Math.min(...active.map((link) => link.expiresAt));
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(expiry - Date.now(), 2_000_000_000),
    );
    return () => window.clearTimeout(timer);
  }, [expiry, now]);
  return (
    <>
      {access.permissions.share && (
        <div className="od-share-stack">
          <strong>生成邀请链接</strong>
          <small>
            任何收到邀请的人都可在登录后加入。链接过期或撤销后，通过它获得的权限将失效。
          </small>
          <div className="od-share-actions">
            <RolePicker name="邀请权限" values={inviteRoles} value={role} onChange={setRole} />
            <Picker
              aria-label="有效期"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            >
              {[1, 7, 30].map((value) => (
                <option key={value} value={value}>
                  {value} 天
                </option>
              ))}
            </Picker>
            <button
              type="button"
              className="od-btn od-primary"
              disabled={active.length >= 16}
              onClick={() =>
                submit(
                  { type: "createLink", role, expiresAt: Date.now() + days * 86_400_000 },
                  "邀请链接已生成",
                )
              }
            >
              <Link2 />
              生成链接
            </button>
          </div>
          {active.length >= 16 && <small>已达到 16 条邀请上限，请先撤销旧邀请。</small>}
          {secret && active.some((link) => link.id === secret.id) && (
            <div className="od-share-secret">
              <strong>请及时复制，关闭窗口后无法再次查看。</strong>
              <CopyField key={secret.id} label="邀请链接" value={secret.url} />
            </div>
          )}
        </div>
      )}
      <div className="od-share-stack">
        <strong>有效邀请 · {active.length}</strong>
        {active.length ? (
          <ul>
            {active.map((link) => (
              <li key={link.id}>
                <strong>
                  {labels[link.role]} · {link.id.slice(-8)}
                </strong>
                <small>{date.format(link.expiresAt)} 到期</small>
                <Confirm
                  label="撤销"
                  warning="通过这条链接获得的权限将立即失效。"
                  onConfirm={() => submit({ type: "revokeLink", id: link.id }, "邀请已撤销")}
                />
              </li>
            ))}
          </ul>
        ) : (
          <small>暂无有效邀请。</small>
        )}
      </div>
    </>
  );
}

export function SharingPanel(props: SharingPanelProps) {
  const { doc, user } = props;
  return (
    <Panel
      key={JSON.stringify([doc.owner, doc.id, user.id, props.access.permissions.role])}
      {...props}
    />
  );
}

function Panel(props: SharingPanelProps) {
  const { access, doc, user, onChange } = props;
  const can = access.permissions;
  const groupId = useId();
  const [section, setSection] = useState<Section>("成员");
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const [notice, setNotice] = useState({ error: false, text: "" });
  const feedback = useRef<HTMLDivElement>(null);
  const [secret, setSecret] = useState<{ url: string; id: string } | null>(null);
  const running = useRef(false);
  const mounted = useRef(false);
  const latest = useRef({ access, onChange });
  useLayoutEffect(() => {
    mounted.current = true;
    latest.current = { access, onChange };
    return () => {
      mounted.current = false;
    };
  }, [access, onChange]);
  useEffect(() => {
    if (!busy) return;
    const timer = window.setTimeout(() => setSlow(true), 8000);
    return () => window.clearTimeout(timer);
  }, [busy]);
  useEffect(() => {
    if (notice.error || slow) feedback.current?.scrollIntoView?.({ block: "nearest" });
  }, [notice, slow]);

  async function run(action: ShareAction | null, message: string): Promise<boolean> {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setNotice({ error: false, text: "" });
    try {
      const result: ShareResult = await (action ? api.share(doc, action) : api.access(doc));
      if (!mounted.current) return false;
      if (
        !result?.access?.permissions ||
        !Array.isArray(result.access.members) ||
        !Array.isArray(result.access.links) ||
        !Array.isArray(result.access.requests)
      ) {
        setNotice({ error: true, text: "未收到完整权限信息，请刷新后确认结果。" });
        return false;
      }
      if (
        JSON.stringify(latest.current.access) !== JSON.stringify(access) &&
        JSON.stringify(latest.current.access) !== JSON.stringify(result.access)
      ) {
        setNotice({ error: true, text: "权限已发生变化，请刷新后确认结果。" });
        return false;
      }
      latest.current.onChange(result.access);
      if (action?.type === "createLink") {
        const added = result.access.links.find(
          (link) =>
            !access.links.some((old) => old.id === link.id) &&
            link.role === action.role &&
            link.expiresAt === action.expiresAt,
        );
        if (!result.token || !added) {
          setSecret(null);
          setNotice({ error: true, text: "未收到完整邀请链接，请检查并撤销新邀请后重试。" });
          return false;
        }
        setSecret({ id: added.id, url: window.location.origin + "/" + docLink(doc, result.token) });
      } else if (secret && !result.access.links.some((link) => link.id === secret.id))
        setSecret(null);
      setNotice({ error: false, text: message });
      return true;
    } catch (error) {
      if (mounted.current) setNotice({ error: true, text: explain(error) });
      return false;
    } finally {
      running.current = false;
      if (mounted.current) {
        setBusy(false);
        setSlow(false);
      }
    }
  }

  const sections: Section[] = ["成员", "邀请", "申请"];
  if (can.manageSettings && access.settings) sections.push("设置");
  const active = sections.includes(section) ? section : "成员";
  function activate(item: Section) {
    setSection(item);
    setNotice({ error: false, text: "" });
  }
  return (
    <div className="od-share">
      <div className="od-share-head">
        <span>
          <LockKeyhole />
          {can.role ? "我的权限 · " + labels[can.role] : "尚未获得访问权限"}
        </span>
        <button
          type="button"
          className="od-icon"
          aria-label="刷新权限"
          disabled={busy}
          onClick={() => run(null, "已刷新权限")}
        >
          <RefreshCw />
        </button>
      </div>
      <div
        ref={feedback}
        role={notice.error ? "alert" : "status"}
        className={notice.error ? "od-share-danger" : "od-share-notice"}
      >
        {slow ? "仍在等待服务器响应，请勿重复提交。" : busy ? "正在更新权限…" : notice.text}
      </div>
      <fieldset disabled={busy} aria-busy={busy}>
        {can.share && (
          <div className="od-share-stack">
            <strong>文档链接</strong>
            <CopyField label="文档链接" value={window.location.origin + "/" + docLink(doc)} />
            <small>仅已有权限的人可以打开，复制链接不会授予新权限。</small>
          </div>
        )}
        {can.manageMembers ? (
          <>
            <div className="od-share-nav" role="tablist" aria-label="权限管理">
              {sections.map((item, index) => (
                <button
                  key={item}
                  id={groupId + "-tab-" + index}
                  role="tab"
                  type="button"
                  aria-selected={item === active}
                  aria-controls={groupId + "-panel-" + index}
                  tabIndex={item === active ? 0 : -1}
                  onClick={() => activate(item)}
                  onKeyDown={(event) => {
                    if (busy || event.altKey || event.ctrlKey || event.metaKey) return;
                    const count = sections.length;
                    let next: number;
                    switch (event.key) {
                      case "ArrowRight":
                        next = (index + 1) % count;
                        break;
                      case "ArrowLeft":
                        next = (index + count - 1) % count;
                        break;
                      case "Home":
                        next = 0;
                        break;
                      case "End":
                        next = count - 1;
                        break;
                      default:
                        return;
                    }
                    event.preventDefault();
                    activate(sections[next]!);
                    document.getElementById(groupId + "-tab-" + next)?.focus();
                  }}
                >
                  {item}
                  {item === "申请" && access.requests.length > 0 && " " + access.requests.length}
                </button>
              ))}
            </div>
            {sections.map((item, index) => (
              <div
                key={item}
                role="tabpanel"
                className="od-share-panel"
                id={groupId + "-panel-" + index}
                aria-labelledby={groupId + "-tab-" + index}
                hidden={item !== active}
                tabIndex={0}
              >
                {active === item && item === "成员" && <Members {...props} submit={run} />}
                {active === item && item === "邀请" && (
                  <Invitations access={access} secret={secret} submit={run} />
                )}
                {active === item && item === "申请" && <Requests access={access} submit={run} />}
                {active === item && item === "设置" && can.manageSettings && access.settings && (
                  <Settings settings={access.settings} submit={run} />
                )}
              </div>
            ))}
          </>
        ) : can.manageSettings && access.settings ? (
          <Settings settings={access.settings} submit={run} />
        ) : (
          <RequestForm key={String(can.requestAccess)} access={access} user={user} submit={run} />
        )}
      </fieldset>
    </div>
  );
}
