import { markdownExtension, MAX_ATTACHMENT } from "../shared/model.js";
import {
  DriveError,
  type DriveDocument,
  type DriveFile,
  type GoogleDrive,
  type GoogleDriveConfig,
} from "./types";

const scope = "https://www.googleapis.com/auth/drive.file";
const filesUrl = "https://www.googleapis.com/drive/v3/files";
const uploadUrl = "https://www.googleapis.com/upload/drive/v3/files";
const folderType = "application/vnd.google-apps.folder";

export class DriveFileTooLargeError extends DriveError {
  constructor() {
    super("invalid");
  }
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
}

interface OAuth {
  initTokenClient(options: {
    client_id: string;
    scope: string;
    include_granted_scopes: false;
    prompt: string;
    callback(response: TokenResponse): void;
    error_callback(): void;
  }): { requestAccessToken(): void };
  revoke(token: string, callback: (response: { successful: boolean }) => void): void;
}

interface DocsView {
  setOwnedByMe(value: boolean): DocsView;
  setIncludeFolders(value: boolean): DocsView;
}
interface PickerBuilder {
  setDeveloperKey(key: string): PickerBuilder;
  setOAuthToken(token: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  addView(view: DocsView): PickerBuilder;
  setCallback(
    callback: (event: { action: string; docs?: { id: string }[] }) => void,
  ): PickerBuilder;
  build(): { setVisible(visible: boolean): void; dispose(): void };
}

interface Picker {
  DocsView: new () => DocsView;
  PickerBuilder: new () => PickerBuilder;
  Action: { PICKED: string; CANCEL: string; ERROR: string };
}

interface Libraries {
  google?: { accounts?: { oauth2: OAuth }; picker?: Picker };
  gapi?: { load(name: string, options: { callback(): void; onerror(): void }): void };
}

// Late SDK callbacks cannot reactivate an aborted or timed-out operation.
function callbackTask<T>(
  signal: AbortSignal,
  start: (done: (result: T) => void, fail: (error: DriveError) => void) => void,
  timeout = 30_000,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => fail(signal.reason);
    const timer = setTimeout(() => fail(new DriveError("unavailable")), timeout);
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
    function fail(error: DriveError) {
      cleanup();
      reject(error);
    }
    signal.addEventListener("abort", abort, { once: true });
    try {
      start((value) => {
        cleanup();
        resolve(value);
      }, fail);
    } catch {
      fail(new DriveError("unavailable"));
    }
  });
}

function script(src: string) {
  const element = document.createElement("script");
  return callbackTask<void>(new AbortController().signal, (done, fail) => {
    element.src = src;
    element.async = true;
    element.onload = () => done();
    element.onerror = () => fail(new DriveError("unavailable"));
    document.head.append(element);
  }).finally(() => element.remove());
}

async function loadLibraries() {
  const libs = window as Window & Libraries;
  await Promise.all([
    libs.google?.accounts?.oauth2 ?? script("https://accounts.google.com/gsi/client"),
    libs.gapi ?? script("https://apis.google.com/js/api.js"),
  ]);
  await callbackTask<void>(new AbortController().signal, (done, fail) => {
    libs.gapi!.load("picker", {
      callback: done,
      onerror: () => fail(new DriveError("unavailable")),
    });
  });
  const oauth = libs.google?.accounts?.oauth2;
  const picker = libs.google?.picker;
  if (!oauth || !picker) throw new DriveError("unavailable");
  return { oauth, picker };
}

let scripts: ReturnType<typeof loadLibraries> | undefined;

async function pick(picker: Picker, config: GoogleDriveConfig, token: string, signal: AbortSignal) {
  let dialog: ReturnType<PickerBuilder["build"]> | undefined;
  try {
    return await callbackTask<string>(
      signal,
      (done, fail) => {
        // Drive may assign text/plain or application/octet-stream to Markdown.
        const view = new picker.DocsView().setOwnedByMe(true).setIncludeFolders(true);
        dialog = new picker.PickerBuilder()
          .setDeveloperKey(config.apiKey)
          .setAppId(config.appId)
          .setOAuthToken(token)
          .addView(view)
          .setCallback(({ action, docs }) => {
            if (action === picker.Action.CANCEL) fail(new DriveError("cancelled"));
            if (action === picker.Action.ERROR) fail(new DriveError("unavailable"));
            if (action === picker.Action.PICKED) {
              if (docs?.length === 1 && docs[0]?.id) done(docs[0].id);
              else fail(new DriveError("invalid"));
            }
          })
          .build();
        dialog.setVisible(true);
      },
      600_000,
    );
  } finally {
    dialog?.dispose();
  }
}

interface Grant {
  token: string;
  expires: number;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
}

function checkGrant(grant: Grant) {
  grant.controller.signal.throwIfAborted();
  if (!grant.token || grant.expires <= Date.now()) {
    clearGrant(grant);
    throw new DriveError("unauthorized");
  }
}

function clearGrant(grant: Grant) {
  clearTimeout(grant.timer);
  grant.token = "";
  grant.controller.abort(new DriveError("unauthorized"));
}

export function createGoogleDrive(config: GoogleDriveConfig): GoogleDrive {
  let sdk: Awaited<ReturnType<typeof loadLibraries>> | undefined;
  let grant: Grant | undefined;

  function active() {
    if (!grant) throw new DriveError("unauthorized");
    checkGrant(grant);
    return grant;
  }

  return {
    async prepare() {
      if (!config.clientId?.trim() || !config.apiKey?.trim() || !/^\d+$/.test(config.appId))
        throw new DriveError("configuration");
      scripts ??= loadLibraries().catch((error) => {
        scripts = undefined;
        throw error;
      });
      sdk = await scripts;
    },
    async authorize() {
      if (!sdk) throw new DriveError("configuration");
      if (grant) clearGrant(grant);
      const next: Grant = { token: "", expires: 0, controller: new AbortController() };
      grant = next;
      const { oauth } = sdk;
      const response = await callbackTask<TokenResponse>(
        next.controller.signal,
        (done, fail) => {
          oauth
            .initTokenClient({
              client_id: config.clientId,
              scope,
              include_granted_scopes: false,
              prompt: "select_account",
              callback: done,
              error_callback: () => fail(new DriveError("denied")),
            })
            .requestAccessToken();
        },
        300_000,
      );
      next.controller.signal.throwIfAborted();
      const seconds = Number(response.expires_in);
      if (
        response.error ||
        typeof response.access_token !== "string" ||
        !response.access_token.trim() ||
        response.scope?.trim() !== scope ||
        !Number.isSafeInteger(seconds) ||
        seconds <= 30
      )
        throw new DriveError("denied");
      const ttl = (Math.min(seconds, 3600) - 30) * 1000;
      next.token = response.access_token;
      next.expires = Date.now() + ttl;
      next.timer = setTimeout(() => clearGrant(next), ttl);
    },
    dispose() {
      if (grant) clearGrant(grant);
      grant = undefined;
    },
    async disconnect() {
      const previous = grant;
      grant = undefined;
      if (!previous) return;
      const token = previous.token;
      clearGrant(previous);
      if (!token) throw new DriveError("revocation");
      await callbackTask<void>(new AbortController().signal, (done, fail) => {
        sdk!.oauth.revoke(token, (response) => {
          if (response?.successful) done();
          else fail(new DriveError("revocation"));
        });
      });
    },
    async open() {
      const current = active();
      const id = await pick(sdk!.picker, config, current.token, current.controller.signal);
      return new DriveSession(current).open(id);
    },
    async save(file, markdown) {
      const source = { ...file };
      const session = new DriveSession(active());
      await session.checkSource(source);
      const name = source.name.replace(markdownExtension, " (copy)$&");
      const copy = await session.saveAs(name, markdown);
      await session.checkSource(source);
      return copy;
    },
    async saveAs(name, markdown) {
      return new DriveSession(active()).saveAs(name, markdown);
    },
    destination(signal) {
      const session = new DriveSession(active(), signal);
      return {
        signal: session.signal,
        createFolder: (name, parent) => session.create(name, parent),
        createFile: (name, data, parent) => session.create(name, parent, data),
        verify: () => session.verify(),
      };
    },
  };
}

interface Metadata extends DriveFile {
  shared: boolean;
  mimeType: string;
  parents?: string[];
  size?: string;
  ownedByMe: boolean;
  trashed: boolean;
}

function checkId(id: string) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) throw new DriveError("invalid");
}

function topFolderParent(meta: Metadata) {
  const { parents } = meta;
  if (!Array.isArray(parents) || parents.length !== 1 || !parents[0] || parents[0] === meta.id)
    throw new DriveError("verification");
  checkId(parents[0]);
  return parents[0];
}

function checkMarkdown(meta: Metadata) {
  if (
    !markdownExtension.test(meta.name) ||
    meta.mimeType.startsWith("application/vnd.google-apps.")
  )
    throw new DriveError("invalid");
  if (typeof meta.size !== "string" || !/^(?:0|[1-9]\d*)$/.test(meta.size))
    throw new DriveError("verification");
  return Number(meta.size);
}

function checkVersion(actual: Metadata, expected: DriveFile) {
  if (actual.version !== expected.version || actual.name !== expected.name)
    throw new DriveError("conflict");
}

async function backoff(attempt: number, signal: AbortSignal) {
  await new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(
      () => {
        signal.removeEventListener("abort", abort);
        resolve();
      },
      1000 * 2 ** attempt + Math.random() * 1000,
    );
    signal.addEventListener("abort", abort, { once: true });
  });
}

class DriveSession {
  readonly signal: AbortSignal;
  private readonly created = new Map<
    string,
    { file: DriveFile; parent?: string; rootParent?: string; folder: boolean }
  >();

  constructor(
    private readonly grant: Grant,
    signal?: AbortSignal,
  ) {
    this.signal = signal
      ? AbortSignal.any([grant.controller.signal, signal])
      : grant.controller.signal;
  }

  private async request(url: string, init: RequestInit = {}, acceptDuplicate = false) {
    this.signal.throwIfAborted();
    checkGrant(this.grant);
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + this.grant.token);
    const response = await fetch(url, {
      ...init,
      headers,
      signal: this.signal,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (response.ok || (acceptDuplicate && response.status === 409)) return response;
    if (response.status === 401) {
      clearGrant(this.grant);
      throw new DriveError("unauthorized");
    }
    if (response.status === 429 || response.status >= 500) throw new DriveError("network");
    if (response.status === 409 || response.status === 412) throw new DriveError("conflict");
    throw new DriveError("denied");
  }

  private async retry<T>(operation: (attempt: number) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await operation(attempt);
        this.signal.throwIfAborted();
        checkGrant(this.grant);
        return result;
      } catch (error) {
        this.signal.throwIfAborted();
        if (error instanceof DriveError && error.code !== "network") throw error;
        if (error instanceof SyntaxError) throw new DriveError("verification");
        if (attempt >= 2) throw new DriveError("network");
        await backoff(attempt, this.signal);
      }
    }
  }

  private async metadata(id: string): Promise<Metadata> {
    checkId(id);
    const fields = "id,name,version,ownedByMe,trashed,shared,parents,mimeType,size";
    const file: Metadata = await this.retry(async () =>
      (await this.request(filesUrl + "/" + id + "?fields=" + fields)).json(),
    );
    if (!file || file.id !== id || file.ownedByMe !== true || file.trashed !== false)
      throw new DriveError("denied");
    if (
      typeof file.version !== "string" ||
      !/^\d+$/.test(file.version) ||
      typeof file.name !== "string" ||
      typeof file.mimeType !== "string" ||
      !file.mimeType
    )
      throw new DriveError("verification");
    return file;
  }

  private async readMedia(
    id: string,
    size: number,
    consume: (chunk: Uint8Array, offset: number) => void | Promise<void>,
  ) {
    await this.retry(async () => {
      const response = await this.request(filesUrl + "/" + id + "?alt=media");
      if (!response.body) throw new DriveError("verification");
      const stream = response.body.getReader();
      let offset = 0;
      try {
        if (response.status !== 200) throw new DriveError("verification");
        for (;;) {
          const { done, value } = await stream.read();
          if (done) break;
          if (value.byteLength > size - offset) throw new DriveError("verification");
          await consume(value, offset);
          offset += value.byteLength;
        }
        if (offset !== size) throw new DriveError("verification");
      } finally {
        void stream.cancel().catch(() => {});
      }
    });
  }

  // Compare against the original blob a chunk at a time, without the editor size limit.
  private async verifyBytes(file: Metadata, data: Blob) {
    if (String(data.size) !== file.size) throw new DriveError("verification");
    await this.readMedia(file.id, data.size, async (chunk, offset) => {
      const expected = new Uint8Array(
        await data.slice(offset, offset + chunk.byteLength).arrayBuffer(),
      );
      if (!chunk.every((byte, index) => byte === expected[index]))
        throw new DriveError("verification");
    });
  }

  async checkSource(file: DriveFile) {
    const meta = await this.metadata(file.id);
    checkVersion(meta, file);
    return checkMarkdown(meta);
  }

  async open(id: string): Promise<DriveDocument> {
    const file = await this.metadata(id);
    const size = checkMarkdown(file);
    if (size > MAX_ATTACHMENT) throw new DriveFileTooLargeError();
    const bytes = new Uint8Array(size);
    await this.readMedia(id, size, (chunk, offset) => bytes.set(chunk, offset));
    if ((await this.checkSource(file)) !== size) throw new DriveError("verification");
    try {
      const markdown = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      if (markdown.includes("\0")) throw new DriveError("invalid");
      return { id, name: file.name, version: file.version, markdown };
    } catch {
      throw new DriveError("invalid");
    }
  }

  async saveAs(name: string, markdown: string): Promise<DriveDocument> {
    if (!markdownExtension.test(name) || /[\p{Surrogate}\0]/u.test(markdown))
      throw new DriveError("invalid");
    const file = await this.create(
      name,
      undefined,
      new Blob([markdown], { type: "text/markdown" }),
    );
    return { ...file, markdown };
  }

  private verifyEntry(meta: Metadata) {
    const entry = this.created.get(meta.id);
    if (!entry) throw new DriveError("invalid");
    if (meta.shared !== false) throw new DriveError("not-private");
    if (entry.folder !== (meta.mimeType === folderType) || entry.file.name !== meta.name)
      throw new DriveError("verification");
    const expectedParent = entry.parent ?? entry.rootParent;
    if (
      expectedParent &&
      (!Array.isArray(meta.parents) ||
        meta.parents.length !== 1 ||
        meta.parents[0] !== expectedParent)
    )
      throw new DriveError("conflict");
    if (!entry.folder) checkVersion(meta, entry.file);
  }

  private async verifyParents(parent?: string) {
    while (parent) {
      const entry = this.created.get(parent);
      if (!entry?.folder) throw new DriveError("invalid");
      this.verifyEntry(await this.metadata(parent));
      parent = entry.parent;
    }
  }

  async verify() {
    for (const id of this.created.keys()) this.verifyEntry(await this.metadata(id));
  }

  async create(name: string, parent?: string, data?: Blob): Promise<DriveFile> {
    if (!name.trim() || /[\p{Cc}\p{Surrogate}]/u.test(name)) throw new DriveError("invalid");
    const generated = await this.retry(async () =>
      (await this.request(filesUrl + "/generateIds?count=1&space=drive&type=files")).json(),
    );
    const id: string = generated?.ids?.[0];
    checkId(id);
    if (this.created.has(id)) throw new DriveError("conflict");
    const mimeType = !data
      ? folderType
      : markdownExtension.test(name)
        ? "text/markdown"
        : "application/octet-stream";
    const metadata = JSON.stringify({ id, name, mimeType, parents: parent ? [parent] : undefined });
    const query = "?ignoreDefaultVisibility=true&fields=id,name,version";
    const jsonHeaders = { "Content-Type": "application/json; charset=UTF-8" };
    // A retry reuses the same Drive-generated ID. A lost acknowledgement can
    // yield 409 on the retry; the independent GETs below are still mandatory.
    const created: DriveFile | undefined = await this.retry(async (attempt) => {
      await this.verifyParents(parent);
      let response: Response;
      if (!data) {
        response = await this.request(
          filesUrl + query,
          { method: "POST", headers: jsonHeaders, body: metadata },
          attempt > 0,
        );
      } else if (data.size <= 5_000_000) {
        const boundary = crypto.randomUUID();
        const body = new Blob(
          [
            "--" +
              boundary +
              "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
              metadata +
              "\r\n--" +
              boundary +
              "\r\nContent-Type: " +
              mimeType +
              "\r\n\r\n",
            data,
            "\r\n--" + boundary + "--\r\n",
          ],
          { type: "multipart/related; boundary=" + boundary },
        );
        response = await this.request(
          uploadUrl + query + "&uploadType=multipart",
          { method: "POST", body },
          attempt > 0,
        );
      } else {
        const initial = await this.request(
          uploadUrl + query + "&uploadType=resumable",
          {
            method: "POST",
            body: metadata,
            headers: {
              ...jsonHeaders,
              "X-Upload-Content-Type": mimeType,
              "X-Upload-Content-Length": String(data.size),
            },
          },
          attempt > 0,
        );
        if (initial.status === 409) return undefined;
        const location = initial.headers.get("Location");
        if (
          !location ||
          !location.startsWith(uploadUrl + "?") ||
          !new URL(location).searchParams.get("upload_id")
        )
          throw new DriveError("verification");
        await this.verifyParents(parent);
        response = await this.request(
          location,
          { method: "PUT", headers: { "Content-Type": mimeType }, body: data },
          attempt > 0,
        );
      }
      if (response.status === 409) return undefined;
      return response.json();
    });
    if (created && (created.id !== id || created.name !== name || !created.version))
      throw new DriveError("verification");
    const meta = await this.metadata(id);
    const file: DriveFile = {
      id,
      name,
      version: created?.version ?? meta.version,
    };
    this.created.set(id, {
      file: { ...file },
      parent,
      folder: !data,
      // Pin the first observed location without following a parent outside the export.
      rootParent: !parent && !data ? topFolderParent(meta) : undefined,
    });
    this.verifyEntry(meta);
    // With a lost create response, the first GET supplied our baseline.
    if (!created) this.verifyEntry(await this.metadata(id));
    if (data) {
      await this.verifyBytes(meta, data);
      this.verifyEntry(await this.metadata(id));
    }
    return file;
  }
}
