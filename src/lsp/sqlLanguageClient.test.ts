import { describe, expect, it } from "vitest";
import { blockDocumentUri, workerTransport } from "./sqlLanguageClient";
import { SCHEMA_PATH } from "./languageServerProtocol";

/** A worker stand-in: records what is posted to it, and can play messages from it. */
function fakeWorker() {
  const posted: unknown[] = [];
  const target = new EventTarget() as EventTarget & { postMessage: (message: unknown) => void };
  target.postMessage = (message) => posted.push(message);
  const receive = (data: unknown) => target.dispatchEvent(new MessageEvent("message", { data }));
  return { worker: target as unknown as Worker, posted, receive };
}

describe("workerTransport", () => {
  it("answers the server's settings request itself: read the in-memory schema file", () => {
    const { worker, posted, receive } = fakeWorker();
    const forwarded: string[] = [];
    workerTransport(worker).subscribe((message) => forwarded.push(message));

    receive({ jsonrpc: "2.0", id: 7, method: "workspace/configuration", params: { items: [{ section: "x" }] } });

    expect(forwarded).toEqual([]);
    expect(posted).toEqual([
      {
        jsonrpc: "2.0",
        id: 7,
        result: [{ connections: [{ name: "graft", adapter: "json", filename: SCHEMA_PATH }] }],
      },
    ]);
  });

  it("passes other messages between JSON text and structured messages", () => {
    const { worker, posted, receive } = fakeWorker();
    const forwarded: string[] = [];
    const transport = workerTransport(worker);
    transport.subscribe((message) => forwarded.push(message));

    receive({ jsonrpc: "2.0", id: 1, result: null });
    transport.send('{"jsonrpc":"2.0","method":"initialized","params":{}}');

    expect(forwarded).toEqual(['{"jsonrpc":"2.0","id":1,"result":null}']);
    expect(posted).toEqual([{ jsonrpc: "2.0", method: "initialized", params: {} }]);
  });
});

describe("blockDocumentUri", () => {
  it("gives each block its own document", () => {
    expect(blockDocumentUri("block-1")).toBe("graft://block/block-1.sql");
  });
});
