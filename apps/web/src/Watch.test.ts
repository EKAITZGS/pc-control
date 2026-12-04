import { describe, expect, it } from "vitest";
import { watchGroups } from "./Watch";

const pc = (id: string, group_id: string | null) => ({ id, name: id, os_version: null, created_at: "", group_id });
describe("watchGroups", () => {
  it("groups PCs by classroom, unassigned last, empty groups hidden, recent alerts hot", () => {
    const now = Date.parse("2026-12-04T12:00:00Z");
    const out = watchGroups({
      groups: [{ id: "a", name: "1º A", settings: {} }, { id: "b", name: "Vacía", settings: {} }],
      devices: [pc("p1", "a"), pc("p2", null), pc("p3", "a")],
      notes: [{ id: 1, device_id: "p3", title: "x", body: "", created_at: "2026-12-04T11:55:00Z" }, { id: 2, device_id: "p1", title: "x", body: "", created_at: "2026-12-04T10:00:00Z" }],
    }, "Sin aula", now);
    expect(out.map((g) => g.name)).toEqual(["1º A", "Sin aula"]);
    expect(out[0].pcs.map((p) => [p.device.id, p.hot])).toEqual([["p1", false], ["p3", true]]);
  });
});
