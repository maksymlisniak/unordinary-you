import { describe, expect, it } from "bun:test";
import { appendPage, emptySource, refreshFirstPage, viewOf, type Source } from "./creationPages";

type Row = { id: string; createdAt: number };
const rows = (prefix: string, times: number[]) => times.map((createdAt, index) => ({ id: `${prefix}${index}`, createdAt }));
const ids = (entries: { job: Row }[]) => entries.map(entry => entry.job.id);
const none = () => false;

describe("creation pages", () => {
  it("shows only entries whose order is certain and names the source bounding the merge", () => {
    let story: Source<Row> = appendPage(emptySource(), { items: rows("s", [100, 90, 80]), nextCursor: "s" });
    const portrait: Source<Row> = appendPage(emptySource(), { items: rows("p", [95, 50]), nextCursor: null });
    let view = viewOf({ story, portrait }, ["story", "portrait"], 5, none);
    // Stories may still hold rows between 80 and 50, so the portrait at 50 waits in the buffer.
    expect(ids(view.visible)).toEqual(["s0", "p0", "s1", "s2"]);
    expect(view).toMatchObject({ need: "story", hasMore: true });
    story = appendPage(story, { items: rows("t", [60, 40]), nextCursor: null });
    view = viewOf({ story, portrait }, ["story", "portrait"], 5, none);
    expect(ids(view.visible)).toEqual(["s0", "p0", "s1", "s2", "t0"]);
    expect(view).toMatchObject({ need: undefined, hasMore: true });
    expect(viewOf({ story, portrait }, ["story", "portrait"], 10, none)).toMatchObject({ hasMore: false });
    // A deleted item lets the buffer fill its place.
    expect(ids(viewOf({ story, portrait }, ["story", "portrait"], 5, entry => entry.job.id === "s1").visible)).toEqual(["s0", "p0", "s2", "t0", "p1"]);
    // A filter uses its single source.
    expect(ids(viewOf({ story, portrait }, ["portrait"], 5, none).visible)).toEqual(["p0", "p1"]);
  });

  it("orders equal timestamps by id, then kind, and waits for unstarted sources", () => {
    const story = appendPage(emptySource<Row>(), { items: [{ id: "b", createdAt: 5 }, { id: "a", createdAt: 5 }], nextCursor: null });
    const portrait = appendPage(emptySource<Row>(), { items: [{ id: "b", createdAt: 5 }, { id: "c", createdAt: 5 }].reverse(), nextCursor: null });
    expect(viewOf({ story, portrait }, ["story", "portrait"], 10, none).visible.map(entry => `${entry.kind}:${entry.job.id}`))
      .toEqual(["portrait:c", "story:b", "portrait:b", "story:a"]);
    expect(viewOf({ story, portrait: emptySource<Row>() }, ["story", "portrait"], 10, none)).toMatchObject({ visible: [], need: "portrait" });
  });

  it("merges a polled first page without losing older loaded pages or their cursor", () => {
    const loaded = appendPage(appendPage(emptySource<Row & { status?: string }>(), { items: rows("a", [100, 90]), nextCursor: "c1" }), { items: rows("b", [80, 70]), nextCursor: "c2" });
    // New row at 110, a0 updated, a1 deleted elsewhere: the fresh page covers down to 80.
    const refreshed = refreshFirstPage(loaded, { items: [{ id: "n", createdAt: 110 }, { id: "a0", createdAt: 100, status: "ready" }, { id: "b0", createdAt: 80 }], nextCursor: "x" }, "story");
    expect(refreshed.items.map(row => row.id)).toEqual(["n", "a0", "b0", "b1"]);
    expect(refreshed.items[1]).toMatchObject({ status: "ready" });
    expect(refreshed).toMatchObject({ cursor: "c2", done: false });
    const complete = refreshFirstPage(loaded, { items: rows("z", [100]), nextCursor: null }, "story");
    expect(complete).toMatchObject({ items: [{ id: "z0" }], cursor: null, done: true });
  });
});
