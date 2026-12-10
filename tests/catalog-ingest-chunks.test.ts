/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from "vitest"
import { chunkIngestResponse, INGEST_CHUNK_ROWS } from "../src/scripts/lib/catalog-ingest-worker"

const rowsOf = (count: number) => Array.from({ length: count }, (_, index) => ({ id: index }))

describe("chunkIngestResponse", () => {
  it("keeps a short result and an error as one message", () => {
    const short = { requestId: 1, rows: rowsOf(10) }
    expect(chunkIngestResponse(short)).toEqual([short])
    const failed = { requestId: 2, error: "bad json" }
    expect(chunkIngestResponse(failed)).toEqual([failed])
  })

  it("splits a large result into partial chunks plus a final unflagged one", () => {
    const messages = chunkIngestResponse({ requestId: 3, rows: rowsOf(INGEST_CHUNK_ROWS * 2 + 5) })
    expect(messages.map((message) => message.rows?.length)).toEqual([INGEST_CHUNK_ROWS, INGEST_CHUNK_ROWS, 5])
    expect(messages.map((message) => !!message.partial)).toEqual([true, true, false])
    expect(messages.flatMap((message) => message.rows ?? [])).toHaveLength(INGEST_CHUNK_ROWS * 2 + 5)
  })

  it("does not emit an empty trailing chunk on an exact multiple", () => {
    const messages = chunkIngestResponse({ requestId: 4, rows: rowsOf(INGEST_CHUNK_ROWS * 2) })
    expect(messages).toHaveLength(2)
    expect(messages[1].partial).toBeUndefined()
  })
})
