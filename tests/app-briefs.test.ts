import { describe, expect, it, vi } from "vitest";

const viewer = { id: "11111111-1111-1111-1111-111111111111", email: "lia@exemplo.com", name: "Lia", defaultFolderId: null, avatarUrl: null };

vi.mock("@/lib/users", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/users")>()),
  resolveDeviceUser: vi.fn(async () => viewer),
}));
vi.mock("@/lib/db", () => ({
  getPool: () => ({
    query: async (sql: string) => {
      if (sql.includes("AS owner_email")) {
        return { rows: [{ id: "m1", title: "Kickoff", started_at: new Date(Date.now() - 86400000), owner_email: viewer.email, speakers: ["Maria Cliente"] }] };
      }
      return { rows: [] };
    },
  }),
}));
vi.mock("@/lib/calendar/settings", () => ({ calendarSettings: () => ({}) }));
vi.mock("@/lib/calendar/agenda", () => ({
  loadTodayAgenda: async () => ({
    state: "ready",
    googleEmail: viewer.email,
    items: [{ id: "evt1", title: "Kickoff", startsAt: new Date(Date.now() + 3600000).toISOString(), endsAt: new Date(Date.now() + 7200000).toISOString(), joinUrl: "https://meet.google.com/abc", joinKind: "meet", others: 1, attendees: [{ name: "Maria Cliente", email: "maria@cliente-externo.com" }], moment: "later" }],
  }),
}));
vi.mock("@/lib/meetings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/meetings")>()),
  readMeetingAs: async () => ({
    meeting: { id: "m1", title: "Kickoff", startedAt: new Date(Date.now() - 86400000), state: "ready" },
    access: { role: "owner", canRead: true, canReadTranscript: true, canReadOwnerNotes: true, canEdit: true, canShare: true, inTrash: false },
  }),
  loadNote: async () => ({ myNotes: "", generated: { summary: "resumo", sections: [], tasks: [] }, templateId: null, generatedAt: null }),
}));

describe("/api/app/briefs", () => {
  it("não devolve nome nem e-mail de convidado, nem na última reunião", async () => {
    const { GET } = await import("@/app/api/app/briefs/route");
    const response = await GET(new Request("http://aveia.test/api/app/briefs", { headers: { authorization: "Bearer x" } }), { params: Promise.resolve({}) });
    const body = await response.json();
    expect(body.briefs.evt1.attendeeCount).toBe(1);
    expect(body.briefs.evt1.last).toEqual({ id: "m1", title: "Kickoff", startedAt: expect.any(String), summary: "resumo", peopleCount: 1 });
    const text = JSON.stringify(body);
    expect(text).not.toContain("Maria");
    expect(text).not.toContain("cliente-externo");
  });
});
