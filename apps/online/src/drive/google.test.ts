// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_ATTACHMENT } from "../shared/model.js";
import { migrateToDrive } from "./migrate";

const config = { clientId: "client", apiKey: "browser-key", appId: "12345" };
const scope = "https://www.googleapis.com/auth/drive.file";
const grant = { scope, access_token: "mock-token", expires_in: "3600" };
const original = {
  id: "source",
  name: "test.MARKDOWN",
  version: "9007199254740993",
  mimeType: "application/octet-stream",
  ownedByMe: true,
  trashed: false,
  shared: false,
  size: "3",
};
const copy = { ...original, id: "new", name: "test (copy).MARKDOWN", version: "1" };

function mockGoogle() {
  let answer: unknown = grant;
  let action = "picked";
  let pickedId = original.id;
  const revoke = vi.fn((_token: string, done: (r: { successful: boolean }) => void) =>
    done({ successful: true }),
  );
  const initTokenClient = vi.fn(
    (args: { callback: (result: unknown) => void; error_callback: () => void }) => ({
      requestAccessToken: () => (answer ? args.callback(answer) : args.error_callback()),
    }),
  );
  const dispose = vi.fn();
  const setOAuthToken = vi.fn();
  const google = {
    accounts: { oauth2: { initTokenClient, revoke } },
    picker: {
      Action: { PICKED: "picked", CANCEL: "cancel", ERROR: "error" },
      DocsView: class {
        setOwnedByMe(value: boolean) {
          expect(value).toBe(true);
          return this;
        }
        setIncludeFolders() {
          return this;
        }
      },
      PickerBuilder: class {
        private callback?: (event: unknown) => void;
        setCallback(fn: (event: unknown) => void) {
          this.callback = fn;
          return this;
        }
        setDeveloperKey(key: string) {
          expect(key).toBe(config.apiKey);
          return this;
        }
        setAppId(id: string) {
          expect(id).toBe(config.appId);
          return this;
        }
        setOAuthToken(token: string) {
          setOAuthToken(token);
          return this;
        }
        addView() {
          return this;
        }
        build() {
          return {
            dispose,
            setVisible: () => this.callback?.({ action, docs: [{ id: pickedId }] }),
          };
        }
      },
    },
  };
  const libs = {};
  const append = vi.fn((element: { src: string; onload: () => void }) => {
    if (element.src === "https://accounts.google.com/gsi/client") Object.assign(libs, { google });
    else if (element.src === "https://apis.google.com/js/api.js")
      Object.assign(libs, {
        gapi: {
          load: (name: string, options: { callback: () => void }) => {
            expect(name).toBe("picker");
            options.callback();
          },
        },
      });
    else throw new Error("unexpected script");
    element.onload();
  });
  vi.stubGlobal("window", libs);
  vi.stubGlobal("document", { head: { append }, createElement: () => ({ remove: vi.fn() }) });
  return {
    append,
    initTokenClient,
    revoke,
    dispose,
    setOAuthToken,
    answer: (value: unknown) => {
      answer = value;
    },
    pick: (next: string, id = original.id) => {
      action = next;
      pickedId = id;
    },
  };
}

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
function queue(...values: unknown[]) {
  for (const value of values) {
    const response =
      value instanceof Response
        ? value
        : typeof value === "string"
          ? new Response(value)
          : Response.json(value);
    fetchMock.mockResolvedValueOnce(response);
  }
}
const errorStatus = (status: number) => new Response(null, { status });

async function setup() {
  const google = mockGoogle();
  const { createGoogleDrive } = await import("./google");
  return { drive: createGoogleDrive(config), google };
}
async function connected() {
  const result = await setup();
  await result.drive.prepare();
  await result.drive.authorize();
  return result;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock.mockReset().mockRejectedValue(new Error("unplanned request")));
});
afterEach(() => {
  for (const [url, init] of fetchMock.mock.calls) {
    expect(new URL(url).origin).toBe("https://www.googleapis.com");
    expect(url).not.toContain(grant.access_token);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer mock-token");
    expect(init).toMatchObject({ cache: "no-store", credentials: "omit", redirect: "error" });
    expect(["GET", "POST", "PUT"]).toContain(init.method ?? "GET");
    if (init.method === "POST")
      expect(new URL(url).searchParams.get("ignoreDefaultVisibility")).toBe("true");
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GIS and Picker", () => {
  it("only loads on prepare, requests just drive.file and clears grants on disconnect", async () => {
    const { drive, google } = await setup();
    await expect(drive.authorize()).rejects.toMatchObject({ code: "configuration" });
    expect(google.append).not.toHaveBeenCalled();
    await drive.prepare();
    await drive.prepare();
    expect(google.append).toHaveBeenCalledTimes(2);
    expect(google.initTokenClient).not.toHaveBeenCalled();
    await drive.authorize();
    expect(google.initTokenClient).toHaveBeenCalledWith(
      expect.objectContaining({
        client_id: "client",
        scope,
        include_granted_scopes: false,
        prompt: "select_account",
      }),
    );
    expect(JSON.stringify(drive)).not.toContain(grant.access_token);
    const destination = drive.destination();
    await drive.disconnect();
    expect(google.revoke).toHaveBeenCalledWith(grant.access_token, expect.any(Function));
    expect(destination.signal.aborted).toBe(true);
    await expect(drive.open()).rejects.toMatchObject({ code: "unauthorized" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { error: "access_denied" },
    { ...grant, scope: scope + " extra" },
    { ...grant, scope: "" },
    { ...grant, expires_in: 0 },
  ])("fails closed on a rejected or unexpected grant %#", async (value) => {
    const { drive, google } = await setup();
    await drive.prepare();
    google.answer(value);
    await expect(drive.authorize()).rejects.toMatchObject({ code: "denied" });
    await expect(drive.open()).rejects.toMatchObject({ code: "unauthorized" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never resumes a migration under a second grant or renews an expired grant automatically", async () => {
    const { drive, google } = await connected();
    const old = drive.destination();
    await drive.authorize();
    await expect(old.createFolder("archive")).rejects.toMatchObject({ code: "unauthorized" });
    await vi.advanceTimersByTimeAsync(3600_000);
    await expect(drive.saveAs("a.md", "")).rejects.toMatchObject({ code: "unauthorized" });
    expect(google.initTokenClient).toHaveBeenCalledTimes(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not claim successful remote revocation when GIS failed", async () => {
    const { drive, google } = await connected();
    google.revoke.mockImplementationOnce((_token, done) => done({ successful: false }));
    await expect(drive.disconnect()).rejects.toMatchObject({ code: "revocation" });
    await expect(drive.open()).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("drops the grant after a 401", async () => {
    const { drive } = await connected();
    queue(errorStatus(401));
    await expect(drive.open()).rejects.toMatchObject({ code: "unauthorized" });
    await expect(drive.open()).rejects.toMatchObject({ code: "unauthorized" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("disposes Picker on cancellation and rejects unsafe IDs", async () => {
    const { drive, google } = await connected();
    google.pick("cancel");
    await expect(drive.open()).rejects.toMatchObject({ code: "cancelled" });
    google.pick("picked", "../files?alt=media");
    await expect(drive.open()).rejects.toMatchObject({ code: "invalid" });
    expect(google.dispose).toHaveBeenCalledTimes(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads Markdown after a real metadata check, preserving CRLF and opaque int64 version", async () => {
    const { drive, google } = await connected();
    queue(original, "a\r\n", original);
    await expect(drive.open()).resolves.toEqual({
      name: original.name,
      id: original.id,
      version: original.version,
      markdown: "a\r\n",
    });
    expect(google.setOAuthToken).toHaveBeenCalledWith(grant.access_token);
    expect(fetchMock.mock.calls[1]?.[0]).toMatch(/source\?alt=media$/);
  });

  it.each([".mdown", ".MdOwN", ".mkd", ".MKD"])(
    "opens, copies and saves as %s without changing the extension or MIME type",
    async (suffix) => {
      const { drive } = await connected();
      const source = { ...original, name: "draft" + suffix };
      const saved = { ...copy, name: "draft (copy)" + suffix };
      const renamed = { ...copy, id: "other", name: "other" + suffix };
      queue(source, "abc", source);
      const opened = await drive.open();
      expect(opened.name).toBe(source.name);
      queue(source, { ids: [saved.id] }, saved, saved, "new", saved, source);
      await expect(drive.save(opened, "new")).resolves.toMatchObject({ name: saved.name });
      queue({ ids: [renamed.id] }, renamed, renamed, "abc", renamed);
      await expect(drive.saveAs(renamed.name, "abc")).resolves.toMatchObject({
        name: renamed.name,
      });
      const writes = fetchMock.mock.calls.filter(([, init]) => init.method === "POST");
      expect(writes).toHaveLength(2);
      for (const [, init] of writes) {
        const body = await (init.body as Blob).text();
        expect(body).toContain('"mimeType":"text/markdown"');
        expect(body).toContain("Content-Type: text/markdown");
      }
    },
  );

  it.each([0, MAX_ATTACHMENT])(
    "streams a valid %i-byte document up to the editor limit",
    async (length) => {
      const { drive } = await connected();
      const file = { ...original, size: String(length) };
      const response = new Response("a".repeat(length));
      const buffer = vi.spyOn(response, "arrayBuffer");
      queue(file, response, file);
      expect((await drive.open()).markdown).toHaveLength(length);
      expect(buffer).not.toHaveBeenCalled();
    },
  );

  it.each([String(MAX_ATTACHMENT + 1), "9223372036854775807"])(
    "refuses %s bytes before requesting media",
    async (size) => {
      const { drive } = await connected();
      const { DriveFileTooLargeError } = await import("./google");
      queue({ ...original, size });
      await expect(drive.open()).rejects.toBeInstanceOf(DriveFileTooLargeError);
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  it.each([undefined, 3, "-1", "3.0", "03"])(
    "rejects invalid Drive sizes %# before reading",
    async (size) => {
      const { drive } = await connected();
      queue({ ...original, size });
      await expect(drive.open()).rejects.toMatchObject({ code: "verification" });
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  it("cancels immediately when another chunk exceeds the declared byte count", async () => {
    const { drive } = await connected();
    const cancel = vi.fn();
    const media = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([97, 98, 99]));
          controller.enqueue(new Uint8Array([100]));
        },
        cancel,
      }),
    );
    queue(original, media);
    await expect(drive.open()).rejects.toMatchObject({ code: "verification" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects short reads, partial responses and inconsistent sizes after download", async () => {
    const { drive } = await connected();
    queue(original, "ab", original, new Response("abc", { status: 206 }), original, "abc", {
      ...original,
      size: "4",
    });
    for (let i = 0; i < 3; i++) {
      await expect(drive.open()).rejects.toMatchObject({ code: "verification" });
    }
  });

  it.each([
    { ownedByMe: false },
    { trashed: true },
    { name: "file.txt" },
    { mimeType: "application/vnd.google-apps.shortcut" },
  ])("refuses unsupported or unowned files %# before downloading", async (fields) => {
    const { drive } = await connected();
    queue({ ...original, ...fields });
    await expect(drive.open()).rejects.toMatchObject({
      code: fields.name || fields.mimeType ? "invalid" : "denied",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects malformed UTF-8 and concurrent edits while opening", async () => {
    const { drive } = await connected();
    queue(original, new Response(new Uint8Array([255, 0, 255])), original, original, "abc", {
      ...original,
      version: "9007199254740994",
    });
    await expect(drive.open()).rejects.toMatchObject({ code: "invalid" });
    await expect(drive.open()).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("copy-only writes", () => {
  it("creates a new private copy and reads it back without PATCH or DELETE", async () => {
    const { drive } = await connected();
    queue(original, { ids: [copy.id] }, copy, copy, "new", copy, original);
    await expect(drive.save(original, "new")).resolves.toEqual({
      id: copy.id,
      name: copy.name,
      version: "1",
      markdown: "new",
    });
    const writes = fetchMock.mock.calls.filter(([, init]) => init.method);
    expect(writes).toHaveLength(1);
    const [url, init] = writes[0]!;
    expect(url).toContain("/upload/drive/v3/files?");
    expect(init.method).toBe("POST");
    const body = await (init.body as Blob).text();
    expect(body).toContain('"id":"new"');
    expect(body).not.toContain("parents");
    expect(body).toContain("\r\n\r\nnew\r\n");
  });

  it("reports source conflicts both before and after a copy", async () => {
    const { drive } = await connected();
    const changed = { ...original, version: "9007199254740994" };
    queue(changed);
    await expect(drive.save(original, "new")).rejects.toMatchObject({ code: "conflict" });
    expect(fetchMock).toHaveBeenCalledOnce();
    queue(original, { ids: [copy.id] }, copy, copy, "new", copy, changed);
    await expect(drive.save(original, "new")).rejects.toMatchObject({ code: "conflict" });
  });

  it("fails on wrong bytes of equal length, changed versions and shared destinations", async () => {
    const { drive } = await connected();
    queue(
      { ids: [copy.id] },
      copy,
      copy,
      "bad",
      { ids: [copy.id] },
      copy,
      copy,
      "new",
      { ...copy, version: "2" },
      { ids: [copy.id] },
      copy,
      { ...copy, shared: true },
    );
    for (const code of ["verification", "conflict", "not-private"]) {
      await expect(drive.saveAs(copy.name, "new")).rejects.toMatchObject({ code });
    }
  });

  it("reuses the preallocated ID after an ambiguous POST, then verifies the 409 result", async () => {
    const { drive } = await connected();
    queue({ ids: [copy.id] }, errorStatus(503), errorStatus(409), copy, copy, "new", copy);
    const result = drive.saveAs(copy.name, "new");
    await vi.advanceTimersByTimeAsync(2100);
    expect((await result).id).toBe(copy.id);
    const writes = fetchMock.mock.calls.filter(([, init]) => init.method === "POST");
    expect(writes).toHaveLength(2);
    for (const [, init] of writes) expect(await (init.body as Blob).text()).toContain('"id":"new"');
  });

  it("does not treat an initial 409 as confirmation", async () => {
    const { drive } = await connected();
    queue({ ids: [copy.id] }, errorStatus(409));
    await expect(drive.saveAs(copy.name, "new")).rejects.toMatchObject({ code: "conflict" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not send a resumable upload to an unexpected location", async () => {
    const { drive } = await connected();
    queue(
      { ids: [copy.id] },
      new Response(null, { headers: { Location: "https://invalid.example/?upload_id=fake" } }),
    );
    await expect(drive.saveAs(copy.name, "a".repeat(5_000_001))).rejects.toMatchObject({
      code: "verification",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  const folder = {
    ...copy,
    name: "archive",
    id: "rootId",
    mimeType: "application/vnd.google-apps.folder",
    parents: ["rootA"],
  };
  const moved = { ...folder, parents: ["otherLocation"], version: "2" };

  it("migrates and checks a binary archive larger than the editor limit", async () => {
    const { drive } = await connected();
    const archive = new Blob([new Uint8Array(MAX_ATTACHMENT + 1).fill(255)]);
    const meta = {
      ...copy,
      name: "sealed.twvault",
      size: String(archive.size),
      parents: [folder.id],
    };
    const location =
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=archive";
    queue(
      { ids: [folder.id] },
      folder,
      folder,
      { ids: [meta.id] },
      folder,
      new Response(null, { headers: { Location: location } }),
      folder,
      meta,
      meta,
      new Response(archive.stream()),
      meta,
      folder,
      meta,
    );
    const file = {
      path: meta.name,
      version: "1",
      read: async () => archive,
      currentVersion: async () => "1",
    };
    const result = await migrateToDrive(drive, { folderName: folder.name, files: [file] });
    expect(result.files).toEqual([{ id: meta.id, path: meta.name }]);
    expect(fetchMock.mock.calls[7]?.[1].body).toBe(archive);
  });

  it("round-trips a binary export into a newly created folder and checks its parent", async () => {
    const { drive } = await connected();
    const data = { ...copy, name: "vault.bin", parents: [folder.id] };
    const bytes = new Uint8Array([0, 255, 254]);
    queue(
      { ids: [folder.id] },
      folder,
      folder,
      { ids: [data.id] },
      { ...folder, version: "2" },
      data,
      data,
      new Response(bytes),
      data,
      { ...folder, version: "3" },
      data,
    );
    const file = {
      path: data.name,
      version: "1",
      read: async () => new Blob([bytes]),
      currentVersion: async () => "1",
    };
    const result = await migrateToDrive(drive, { folderName: "archive", files: [file] });
    expect(result).toEqual({ folderId: "rootId", files: [{ id: "new", path: "vault.bin" }] });
    const body = fetchMock.mock.calls[5]![1].body as Blob;
    expect(await body.text()).toContain('"parents":["rootId"]');
    const raw = new Uint8Array(await body.arrayBuffer());
    expect(raw.slice(raw.indexOf(0), raw.indexOf(0) + bytes.length)).toEqual(bytes);
  });

  it("stops before uploading into a folder that became shared", async () => {
    const { drive } = await connected();
    queue({ ids: [folder.id] }, folder, folder, { ids: [copy.id] }, { ...folder, shared: true });
    const destination = drive.destination();
    await destination.createFolder(folder.name);
    await expect(
      destination.createFile(copy.name, new Blob(["new"]), folder.id),
    ).rejects.toMatchObject({ code: "not-private" });
    expect(fetchMock.mock.calls.some(([url]) => url.includes("/upload/"))).toBe(false);
  });

  it.each([
    { parents: undefined },
    { parents: [] },
    { parents: ["rootA", "rootB"] },
    { parents: [""] },
    { parents: [folder.id] },
    { parents: "x" },
  ])("rejects an unconfirmed initial parent %#", async (fields) => {
    const { drive } = await connected();
    queue({ ids: [folder.id] }, folder, { ...folder, ...fields });
    await expect(drive.destination().createFolder(folder.name)).rejects.toMatchObject({
      code: "verification",
    });
  });

  it("stops before the first upload if the private top folder moves", async () => {
    const { drive } = await connected();
    queue({ ids: [folder.id] }, folder, folder, { ids: [copy.id] }, moved);
    const file = {
      path: "note.md",
      version: "1",
      currentVersion: async () => "1",
      read: async () => new Blob(["new"]),
    };
    await expect(
      migrateToDrive(drive, { folderName: folder.name, files: [file] }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(fetchMock.mock.calls.some(([url]) => url.includes("/upload/"))).toBe(false);
  });

  it("rechecks the top folder even when the immediate parent has not moved", async () => {
    const { drive } = await connected();
    const nested = { ...folder, id: "child", name: "assets", parents: [folder.id] };
    queue(
      { ids: [folder.id] },
      folder,
      folder,
      { ids: [nested.id] },
      folder,
      nested,
      nested,
      { ids: [copy.id] },
      nested,
      { ...moved, version: folder.version },
    );
    const destination = drive.destination();
    await destination.createFolder(folder.name);
    await destination.createFolder(nested.name, folder.id);
    await expect(
      destination.createFile("asset.bin", new Blob(["new"]), nested.id),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(fetchMock.mock.calls.some(([url]) => url.includes("/upload/"))).toBe(false);
  });

  it("fails the final batch verification if the folder moved after upload", async () => {
    const { drive } = await connected();
    const data = { ...copy, name: "note.md", parents: [folder.id] };
    queue(
      { ids: [folder.id] },
      folder,
      folder,
      { ids: [data.id] },
      folder,
      data,
      data,
      "new",
      data,
      moved,
      data,
    );
    const file = {
      path: data.name,
      version: "1",
      currentVersion: async () => "1",
      read: async () => new Blob(["new"]),
    };
    const onProgress = vi.fn();
    await expect(
      migrateToDrive(drive, { folderName: folder.name, files: [file], onProgress }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(onProgress).toHaveBeenCalledWith({ completed: 1, total: 1, path: data.name });
  });

  it("pins the first readback after a retried folder creation returns 409", async () => {
    const { drive } = await connected();
    queue({ ids: [folder.id] }, errorStatus(503), errorStatus(409), folder, moved);
    const result = expect(drive.destination().createFolder(folder.name)).rejects.toMatchObject({
      code: "conflict",
    });
    await vi.advanceTimersByTimeAsync(2100);
    await result;
  });

  it.each([5_000_001, MAX_ATTACHMENT + 1])(
    "uses a single resumable PUT for %i bytes and verifies the returned bytes",
    async (length) => {
      const { drive } = await connected();
      const text = "m".repeat(length);
      const meta = { ...copy, size: String(text.length) };
      const location =
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=mock";
      queue(
        { ids: [copy.id] },
        new Response(null, { headers: { Location: location } }),
        meta,
        meta,
        text,
        meta,
      );
      const result = await drive.saveAs(copy.name, text);
      expect(result.id).toBe(copy.id);
      const [url, init] = fetchMock.mock.calls[2]!;
      expect(url).toBe(location);
      expect(init.method).toBe("PUT");
      expect((init.body as Blob).size).toBe(text.length);
    },
  );

  it("cancels a pending backoff without starting another request", async () => {
    const { drive } = await connected();
    const cancel = new AbortController();
    queue(errorStatus(429));
    const pending = drive.destination(cancel.signal).createFolder("copy");
    await vi.advanceTimersByTimeAsync(100);
    cancel.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
