import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

class FakeWorker {
  static instances: FakeWorker[] = []
  terminated = false
  listeners = new Map<string, (event: any) => void>()
  posted: any[] = []
  constructor() {
    FakeWorker.instances.push(this)
  }
  addEventListener(type: string, listener: (event: any) => void) {
    this.listeners.set(type, listener)
  }
  postMessage(message: any) {
    this.posted.push(message)
  }
  terminate() {
    this.terminated = true
  }
  reply(data: any) {
    this.listeners.get("message")?.({ data })
  }
}

const labels = { uncategorized: "Uncategorized", directStream: "Live stream" }

describe("releaseCatalogIngestWorker", () => {
  beforeEach(() => {
    FakeWorker.instances = []
    vi.resetModules()
    vi.stubGlobal("Worker", FakeWorker)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("keeps the worker while a request is pending and releases it once that settles", async () => {
    const client = await import("../src/scripts/lib/catalog-ingest-client")
    const pending = client.ingestM3UText("#EXTM3U", {} as any, labels)
    const worker = FakeWorker.instances[0]
    client.releaseCatalogIngestWorker()
    expect(worker.terminated).toBe(false)

    worker.reply({ requestId: worker.posted[0].requestId, rows: [], epgUrls: [] })
    await expect(pending).resolves.toEqual({ rows: [], epgUrls: [] })
    expect(worker.terminated).toBe(true)
  })

  it("releases immediately when idle and does not release later without a request", async () => {
    const client = await import("../src/scripts/lib/catalog-ingest-client")
    const pending = client.ingestM3UText("#EXTM3U", {} as any, labels)
    const worker = FakeWorker.instances[0]
    worker.reply({ requestId: worker.posted[0].requestId, rows: [], epgUrls: [] })
    await pending
    expect(worker.terminated).toBe(false)
    client.releaseCatalogIngestWorker()
    expect(worker.terminated).toBe(true)
  })
})
