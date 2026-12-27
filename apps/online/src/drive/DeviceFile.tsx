import { invertedEffects } from "@codemirror/commands";
import { Prec, StateEffect, StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { ThatsWriteEditorInstance } from "@thatswrite/core";
import { ThatsWriteEditor, type EditorMode, type ThatsWritePlugin } from "@thatswrite/react";
import { Download, FolderOpen, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { downloadBlob } from "../client/download.js";
import { safeName } from "../client/export.js";
import { bytesLabel, markdownAccept, markdownExtension, MAX_ATTACHMENT } from "../shared/model.js";
import "./device-file.css";

const mime = "text/markdown;charset=utf-8";
const messages = {
  original: "仅在本页编辑，不上传",
  edited: "已修改，请下载副本",
  requested: "已发起下载，请确认已保存",
  failed: "内容仍保留在本页",
  blocked: "设备模式不打开外部链接",
};
type Props = { plugins: readonly ThatsWritePlugin[] };
type Source = {
  name: string;
  original: Blob;
  text: string;
  bom: string;
  eol: string;
  mixed: string;
};

function decode(name: string, bytes: ArrayBuffer): Source {
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  if (raw.includes("\0")) throw new Error("binary");
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const eol = raw.match(/\r\n?|\n/)?.[0] ?? "\n";
  // One marker per line break only for mixed files. B represents CRLF.
  const mixed = /[\r\n]/.test(raw.replaceAll(eol, ""))
    ? raw.replace(/[^\r\n]+|\r\n/g, (part) => (part === "\r\n" ? "B" : ""))
    : "";
  return {
    name,
    original: new Blob([bytes], { type: mime }),
    text: raw.slice(bom.length).replace(/\r\n?/g, "\n"),
    bom,
    eol,
    mixed,
  };
}

// CodeMirror uses LF internally. Keep existing mixed delimiters attached to
// their lines when edits insert or remove lines above them.
function lineEndings(source: Source) {
  const inserted = source.eol === "\r\n" ? "B" : source.eol;
  const restore = StateEffect.define<string>();
  return StateField.define<string>({
    create: () => source.mixed,
    // Undo of a deletion only restores an LF in CodeMirror's normalized text.
    provide: (field) =>
      invertedEffects.of((tr) =>
        source.mixed && tr.docChanged ? [restore.of(tr.startState.field(field))] : [],
      ),
    update(markers, tr) {
      if (!source.mixed || !tr.docChanged) return markers;
      const previous = tr.effects.findLast((effect) => effect.is(restore));
      if (previous) return previous.value;
      let next = "",
        cursor = 0;
      tr.changes.iterChanges((from, to, _fromB, _toB, text) => {
        const start = tr.startState.doc.lineAt(from).number - 1;
        const end = tr.startState.doc.lineAt(to).number - 1;
        const count = text.lines - 1;
        if (count === end - start) return;
        next +=
          markers.slice(cursor, start) +
          markers.slice(start, end).slice(0, count).padEnd(count, inserted);
        cursor = end;
      });
      return next + markers.slice(cursor);
    },
  });
}

function DeviceEditor({ source, plugins, close }: Props & { source: Source; close: () => void }) {
  const editor = useRef<ThatsWriteEditorInstance | null>(null);
  const [mode, setMode] = useState<EditorMode>("pure");
  const [status, setStatus] = useState<keyof typeof messages>("original");
  const endings = useMemo(() => lineEndings(source), [source]);
  const localPlugins = useMemo(
    () => [
      ...plugins,
      {
        name: "device-file",
        cmExtensions: [
          endings,
          // Intercept the core editor's modified-click shortcut before it opens a tab.
          Prec.highest(
            EditorView.domEventHandlers({
              click(event) {
                if (
                  !(event.ctrlKey || event.metaKey) ||
                  !(event.target instanceof Element) ||
                  !event.target.closest("[data-tw-href]")
                )
                  return false;
                setStatus("blocked");
                return true;
              },
            }),
          ),
        ],
        allowImagePreview: () => false,
        allowCodeHighlight: false,
      },
    ],
    [plugins, endings],
  );

  function changed() {
    return !!editor.current && editor.current.getValue() !== source.text;
  }

  function dismiss() {
    if (
      changed() &&
      !window.confirm(
        status === "requested"
          ? "请先确认副本已下载到设备。确定关闭并清除本页的修改？"
          : "修改只保留在本页。请先下载副本，或确定放弃修改并关闭。",
      )
    )
      return;
    close();
  }
  useLayoutEffect(() => {
    function protect(event: BeforeUnloadEvent) {
      if (!changed()) return;
      event.preventDefault();
      event.returnValue = true;
    }
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (!event.isComposing && !event.repeat) download();
      }
    }
    window.addEventListener("beforeunload", protect);
    window.addEventListener("keydown", shortcut);
    return () => {
      window.removeEventListener("beforeunload", protect);
      window.removeEventListener("keydown", shortcut);
    };
  }, [source, endings]);

  function download() {
    const instance = editor.current;
    if (!instance) return;
    try {
      let data = source.original;
      const text = instance.getValue();
      if (text !== source.text) {
        if (/[\p{Surrogate}\0]/u.test(text)) throw new Error("encoding");
        const markers = instance.view.state.field(endings);
        let line = 0;
        const body = source.mixed
          ? text.replace(/\n/g, () => {
              const mark = markers[line++];
              return mark === "B" ? "\r\n" : (mark ?? source.eol);
            })
          : text.replaceAll("\n", source.eol);
        data = new Blob([source.bom, body], { type: mime });
      }
      const dot = source.name.lastIndexOf(".");
      downloadBlob(data, safeName(source.name.slice(0, dot)) + "-副本" + source.name.slice(dot));
      setStatus("requested");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
      className="od-device-overlay"
    >
      <Modal className="od-device-modal">
        <Dialog className="od-device-dialog" aria-label={"设备文件 " + source.name}>
          <header className="od-device-header">
            <div className="od-device-title">
              <Heading slot="title" title={source.name}>
                <bdi>{source.name}</bdi>
              </Heading>
              <p role="status">{messages[status]}</p>
            </div>
            <button type="button" className="od-btn od-primary" onClick={download}>
              <Download aria-hidden />
              下载副本
            </button>
            <button type="button" className="od-icon" aria-label="关闭设备文件" onClick={dismiss}>
              <X aria-hidden />
            </button>
          </header>
          {status === "failed" && (
            <p className="od-device-error" role="alert">
              无法下载副本。内容仍在本页，请检查正文和浏览器下载权限。
            </p>
          )}
          <ThatsWriteEditor
            className="od-device-editor"
            ref={editor}
            plugins={localPlugins}
            ariaLabel="设备文件 Markdown 正文"
            defaultValue={source.text}
            mode={mode}
            onModeChange={setMode}
            showModeHint={false}
            storageKey="thatswrite:device-mode"
            onChange={(text) => setStatus(text === source.text ? "original" : "edited")}
          />
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** The host keys this local-only picker by account so a new account cannot inherit a draft. */
export function DeviceFile({ plugins }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  const [source, setSource] = useState<Source | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  function clear() {
    revision.current++;
    setSource(null);
    setError("");
    setLoading(false);
  }
  useLayoutEffect(() => {
    window.addEventListener("pagehide", clear);
    return () => {
      revision.current++;
      window.removeEventListener("pagehide", clear);
    };
  }, []);

  async function select(file: File) {
    if (source) return;
    const request = ++revision.current;
    setLoading(false);
    if (!markdownExtension.test(file.name)) {
      setError("请选择 " + markdownAccept.replaceAll(",", "、") + " 文件。");
      return;
    }
    if (file.size > MAX_ATTACHMENT) {
      setError("请选择不超过 " + bytesLabel(MAX_ATTACHMENT) + " 的 Markdown 文件。");
      return;
    }
    setError("");
    setLoading(true);
    try {
      const bytes = await file.arrayBuffer();
      if (request !== revision.current) return;
      if (bytes.byteLength !== file.size) throw new Error("short read");
      setSource(decode(file.name, bytes));
    } catch {
      if (request === revision.current) setError("无法读取文件，请确认它是可访问的 UTF-8 文本。");
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }
  return (
    <>
      <button
        className="od-btn od-device-open"
        type="button"
        aria-haspopup="dialog"
        onClick={() => input.current?.click()}
      >
        <FolderOpen aria-hidden />
        从设备打开 Markdown
      </button>
      <input
        hidden
        ref={input}
        type="file"
        aria-label="选择设备上的 Markdown 文件"
        accept={markdownAccept}
        disabled={!!source}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void select(file);
        }}
      />
      {loading && <p role="status">正在读取文件…</p>}
      {error && (
        <p role="alert" className="od-device-error">
          {error}
        </p>
      )}
      {source && <DeviceEditor source={source} plugins={plugins} close={clear} />}
    </>
  );
}
