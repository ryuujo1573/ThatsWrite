import { useEffect, useState, type RefObject } from "react";
import { Download, FilePlus2, Paperclip, Trash2, Upload } from "lucide-react";
import {
  getEditorHeadings,
  goToHeading,
  insertLink,
  isSafeUrl,
  type OutlineHeading,
  type ThatsWriteEditorInstance,
} from "@thatswrite/core";
import { bytesLabel, docPath, type DocData, type Asset } from "../shared/model.js";
import { explain, post, request } from "../client/api.js";
import { downloadBlob } from "../client/download.js";
import { Warning } from "./chrome.js";
import { modKey } from "./DocumentMenu.js";

export { downloadBlob } from "../client/download.js";
export function Attachments({
  doc,
  upload,
  changed,
  insert,
  busy,
}: {
  doc: DocData;
  upload: () => void;
  changed: () => void;
  insert: (file: Asset) => void;
  busy: boolean;
}) {
  const [error, warn] = useState("");
  const [pending, setPending] = useState(false);
  const can = doc.access.permissions;
  async function act(file: Asset, remove: boolean) {
    if (remove && !window.confirm("移除「" + file.name + "」？正文和历史版本中的链接会失效。"))
      return;
    try {
      setPending(true);
      warn("");
      if (remove) {
        await post(docPath(doc) + "/remove-asset", { id: file.id });
        changed();
      } else {
        const res = await request(docPath(doc) + "/assets/" + file.id);
        downloadBlob(await res.blob(), file.name);
      }
    } catch (e) {
      warn(explain(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="od-assets">
      {can.edit && (
        <button className="od-btn" onClick={upload} disabled={busy || pending}>
          <Upload />
          上传附件
        </button>
      )}
      {error && <Warning>{error}</Warning>}
      <p className="od-support">
        {can.edit
          ? "每个文件最多 8 MB，计入所有者的存储空间。"
          : "这里只显示已上传到此文档的附件。"}
      </p>
      {doc.assets.length === 0 ? (
        <p className="od-panel-empty">还没有附件</p>
      ) : (
        doc.assets.map((file) => (
          <div className="od-asset" key={file.id}>
            <Paperclip size={17} />
            <div>
              <strong>{file.name}</strong>
              <small>{bytesLabel(file.bytes)}</small>
            </div>
            {can.edit && (
              <button
                className="od-icon"
                onClick={() => insert(file)}
                aria-label={"插入 " + file.name}
                title="插入正文"
              >
                <FilePlus2 />
              </button>
            )}
            {can.download && (
              <button
                className="od-icon"
                onClick={() => void act(file, false)}
                disabled={pending}
                aria-label={"下载 " + file.name}
                title="下载"
              >
                <Download />
              </button>
            )}
            {can.role === "owner" && (
              <button
                className="od-icon"
                onClick={() => void act(file, true)}
                disabled={pending}
                aria-label={"移除 " + file.name}
                title="移除附件"
              >
                <Trash2 />
              </button>
            )}
          </div>
        ))
      )}
    </div>
  );
}
export function Outline({
  editor,
  sourceVersion,
  position,
  clicked,
}: {
  editor: RefObject<ThatsWriteEditorInstance | null>;
  sourceVersion: number;
  position: number;
  clicked: () => void;
}) {
  const [headings, set] = useState<readonly OutlineHeading[]>([]);
  useEffect(() => {
    let frame = 0;
    function refresh() {
      if (editor.current) set(getEditorHeadings(editor.current.view));
      else frame = requestAnimationFrame(refresh);
    }
    const timer = setTimeout(refresh, sourceVersion ? 160 : 0);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [editor, sourceVersion]);
  const current = headings.findLast((item) => item.from <= position);
  return (
    <nav className="od-outline" aria-label="文档章节">
      {headings.length === 0 && <p className="od-panel-empty">添加标题后，章节会显示在这里。</p>}
      {headings.map((h) => (
        <button
          key={h.from}
          title={h.text}
          aria-current={current === h ? "location" : undefined}
          style={{ paddingInlineStart: 12 + Math.min(h.level - 1, 4) * 12 }}
          onClick={() => {
            if (editor.current) {
              goToHeading(editor.current.view, h);
              clicked();
            }
          }}
        >
          {h.text}
        </button>
      ))}
    </nav>
  );
}
export function Shortcuts() {
  return (
    <div className="od-keys">
      {[
        ["立即同步", "S"],
        ["撤销", "Z"],
        ["重做", "⇧Z"],
        ["加粗", "B"],
        ["斜体", "I"],
        ["行内代码", "E"],
        ["删除线", "⇧S"],
        ["一级至三级标题", "Alt + 1 / 2 / 3"],
        ["正文", "Alt + 0"],
        ["打印", "P"],
      ].map(([label, key]) => (
        <div key={key}>
          {label}
          <kbd>
            {modKey}
            {key}
          </kbd>
        </div>
      ))}
    </div>
  );
}
export function NewLink({
  editor,
  done,
}: {
  editor: RefObject<ThatsWriteEditorInstance | null>;
  done: () => void;
}) {
  const [message, warn] = useState("");
  const [url, set] = useState("");
  const selection = () => {
    const state = editor.current?.view.state;
    return state?.sliceDoc(state.selection.main.from, state.selection.main.to) ?? "";
  };
  const [original, remember] = useState(selection);
  const [name, title] = useState(original);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isSafeUrl(url) || /[\s<>]/.test(url.trim()))
          return warn("请输入有效的网页地址或文内锚点");
        const current = selection();
        if (current !== original) {
          remember(current);
          title(current);
          return warn("选中的正文已变动。请核对最新文字，再次确认插入。");
        }
        const label = (name.trim() || url.trim()).replace(/[\\[\]]/g, "\\$&");
        if (
          !editor.current ||
          !insertLink(
            editor.current.view,
            url.trim().replaceAll("(", "%28").replaceAll(")", "%29"),
            label,
          )
        )
          return warn("当前无法插入链接");
        done();
      }}
    >
      <label className="od-field">
        链接地址
        <input
          className="od-input"
          autoFocus
          placeholder="https:// 或 #章节"
          value={url}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <label className="od-field">
        显示文字
        <input className="od-input" value={name} onChange={(e) => title(e.target.value)} />
      </label>
      {message && <Warning>{message}</Warning>}
      <div className="od-actions">
        <button className="od-btn od-primary">插入链接</button>
      </div>
    </form>
  );
}
