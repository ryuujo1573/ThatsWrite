import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Button,
  Dialog,
  Heading,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover,
  Separator,
  Text,
} from "react-aria-components";
import {
  AlertCircle,
  Check,
  ChevronRight,
  LoaderCircle,
  Moon,
  Sun,
  X,
  type LucideIcon,
} from "lucide-react";
import type { Session } from "../shared/model.js";

// Other deployments can use a different OIDC issuer. Only the hosted app
// should direct its users to the production Zako account portal.
export function zakoAccountPage(login: Session["login"] | undefined) {
  return login === "oidc" && location.origin === "https://write.zako.tv"
    ? "https://login.zako.tv/account"
    : undefined;
}

export function Mark({ small = false }: { small?: boolean }) {
  return (
    <span className="od-brand">
      <svg aria-hidden="true" viewBox="0 0 36 36" width="32" height="32">
        <rect width="36" height="36" rx="10" fill="currentColor" />
        <path
          d="M7 11.5h6.4l-1.9 12.8 8-10.4-1.2 10.4 10-13.4"
          fill="none"
          stroke="var(--od-on-accent)"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="3.2"
        />
      </svg>
      {!small && <span>ThatsWrite</span>}
    </span>
  );
}
export function ThemeSwitch() {
  const [dark, setDark] = useState(document.documentElement.dataset.theme === "dark");
  const label = dark ? "切换到浅色" : "切换到深色";
  return (
    <button
      className="od-icon"
      title={label}
      aria-label={label}
      onClick={() => {
        const theme = dark ? "light" : "dark";
        document.documentElement.dataset.theme = theme;
        setDark(!dark);
        try {
          localStorage.setItem("tw-online-theme", theme);
        } catch {
          /* Theme is optional. */
        }
      }}
    >
      {dark ? <Sun /> : <Moon />}
    </button>
  );
}
export function initializeTheme() {
  let theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  try {
    theme = localStorage.getItem("tw-online-theme") || theme;
  } catch {
    /* Ignore disabled local storage. */
  }
  document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
}
export function Avatar({
  name,
  color,
  index = 0,
}: {
  name: string;
  color?: string;
  index?: number;
}) {
  return (
    <bdi
      title={name}
      className={"od-avatar od-tone-" + (index % 3)}
      style={color ? { backgroundColor: color, color: "var(--od-white)" } : undefined}
    >
      {Array.from(name)[0]?.toUpperCase()}
    </bdi>
  );
}
export function Sheet({
  title,
  close,
  children,
  compact = false,
  locked = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  compact?: boolean;
  locked?: boolean;
}) {
  // Disabling the focused submit button can leave focus on the document body.
  // Return it to the open dialog so React Aria can still handle Escape and Tab.
  const dialog = useRef<HTMLElement>(null);
  useEffect(() => {
    const frame = dialog.current;
    if (!frame) return;
    const doc = frame.ownerDocument;
    function refocus(event: FocusEvent) {
      if (event.relatedTarget) return;
      queueMicrotask(() => {
        if (
          frame?.isConnected &&
          doc.activeElement === doc.body &&
          !frame.closest('[inert],[aria-hidden="true"]')
        )
          frame.focus({ preventScroll: true });
      });
    }
    frame.addEventListener("focusout", refocus);
    return () => frame.removeEventListener("focusout", refocus);
  }, []);
  return (
    <ModalOverlay
      isOpen
      className="od-overlay"
      isDismissable={!locked}
      isKeyboardDismissDisabled={locked}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Modal className={"od-sheet" + (compact ? " od-compact" : "")}>
        <Dialog ref={dialog} aria-label={title}>
          <header>
            <Heading slot="title">{title}</Heading>
            <button className="od-icon" disabled={locked} aria-label="关闭" onClick={close}>
              <X />
            </button>
          </header>
          <div className="od-sheet-content">{children}</div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
export interface Option {
  label: string;
  run: () => void;
  icon?: LucideIcon;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
}
export function Options({
  label,
  trigger,
  items,
  className = "od-icon",
  placement = "bottom end",
  menuKey,
  tabIndex,
  onOpenChange,
  isOpen,
}: {
  label: string;
  trigger: ReactNode;
  items: (Option | null)[];
  className?: string;
  placement?: "bottom start" | "bottom end" | "top start";
  tabIndex?: number;
  menuKey?: string;
  onOpenChange?: (open: boolean) => void;
  isOpen?: boolean;
}) {
  return (
    <MenuTrigger isOpen={isOpen} onOpenChange={onOpenChange}>
      <Button
        className={className}
        excludeFromTabOrder={tabIndex === -1}
        aria-label={label}
        data-menu-key={menuKey}
      >
        {trigger}
      </Button>
      <Popover className="od-popover" placement={placement} offset={4}>
        <Menu aria-label={label} className="od-menu">
          {items.map((option, i) => {
            if (!option) return <Separator key={i} className="od-separator" />;
            const Icon = option.checked ? Check : option.icon;
            return (
              <MenuItem
                key={i}
                id={String(i)}
                textValue={option.label}
                isDisabled={option.disabled}
                onAction={option.run}
                className={"od-option" + (option.danger ? " od-danger" : "")}
              >
                {Icon ? <Icon size={16} aria-hidden /> : <span />}
                <Text slot="label">{option.label}</Text>
                {option.shortcut && <kbd>{option.shortcut}</kbd>}
              </MenuItem>
            );
          })}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
export function Loading({ label = "正在打开文档库" }: { label?: string }) {
  return (
    <div className="od-loading" role="status">
      <LoaderCircle className="od-spin" />
      {label}
    </div>
  );
}
export function Warning({ children }: { children: ReactNode }) {
  return (
    <div className="od-warning" role="alert">
      <AlertCircle size={16} />
      <span>{children}</span>
    </div>
  );
}
export function Notice({ text, clear }: { text: string; clear: () => void }) {
  useEffect(() => {
    if (!text) return;
    const timer = setTimeout(clear, 3600);
    return () => clearTimeout(timer);
  }, [text, clear]);
  return text ? (
    <div className="od-notice" role="status">
      {text}
      <button aria-label="关闭提示" className="od-icon" onClick={clear}>
        <X />
      </button>
    </div>
  ) : null;
}
export function PageError({
  title,
  message,
  action,
  label,
}: {
  title: string;
  message: string;
  action: () => void;
  label: string;
}) {
  return (
    <main className="od-problem">
      <Mark />
      <h1>{title}</h1>
      <p>{message}</p>
      <button onClick={action} className="od-btn">
        {label}
        <ChevronRight />
      </button>
    </main>
  );
}
// Keep the current URL, never loop on reload or print exception details from a private document.
export class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (this.state.failed)
      return (
        <PageError
          title="暂时无法显示此页面"
          message="可能有新版本发布，或网络连接中断。请确认已保存所需的本地内容后重新加载。"
          label="重新加载"
          action={() => location.reload()}
        />
      );
    return this.props.children;
  }
}
export function Privacy() {
  return (
    <div className="od-info">
      <h3>普通文档</h3>
      <p>
        普通 Markdown
        文档在官方库中保存，服务器需要处理正文、批注和附件以支持协作。默认仅作者可访问。免费空间为
        100 MB，包含素材、历史版本、密文和回收站。
      </p>
      <h3>高密文档</h3>
      <p>
        标题、正文和附件在本机加密，仅限本人解锁。服务可见账号、文档标识、大小与时间。请离线保管恢复码，遗失全部解锁方式后无法找回。请使用可信浏览器，扩展程序、录屏与已解锁设备仍可能接触明文。
      </p>
      <h3>Google Drive</h3>
      <p>
        登录不会授予网盘权限。单独连接后，可打开你选择的文件或将文档库副本迁出。迁出不删除原件，普通
        Markdown 副本由你的 Google 账号管理。
      </p>
    </div>
  );
}
