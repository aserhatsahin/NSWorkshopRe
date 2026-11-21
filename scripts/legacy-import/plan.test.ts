import { describe, expect, it } from "vitest";
import { buildImportPlan, productName, type LegacyExport, type LegacyStudent, type ReviewDecisions } from "./plan";

function student(overrides: Partial<LegacyStudent> = {}): LegacyStudent {
  return {
    legacyId: 1,
    name: "  Ayşe   Yılmaz ",
    guardianName: "Fatma Yılmaz",
    contactInfo: "0531 000 00 00",
    courseStart: "2025-10-03",
    activeSince: null,
    monthlyFee: 400000,
    totalDebt: 1250000,
    groupLegacyId: 16,
    isActive: true,
    photo: null,
    fees: [
      { legacyId: 10, dateStart: "2025-10-03", dateEnd: "2025-11-02", paid: true, remaining: 0 },
      { legacyId: 11, dateStart: "2026-01-03", dateEnd: "2026-02-02", paid: false, remaining: 150000 },
      { legacyId: 12, dateStart: "2026-02-03", dateEnd: "2026-03-02", paid: false, remaining: 400000 },
      { legacyId: 13, dateStart: "2026-03-03", dateEnd: "2026-04-02", paid: false, remaining: 400000 },
    ],
    purchases: [
      { legacyId: 20, productLegacyId: 5, productName: "Tuval", date: "2026-01-10", paid: true, remaining: 0 },
      { legacyId: 21, productLegacyId: 5, productName: "Tuval", date: "2026-02-10", paid: false, remaining: 300000 },
    ],
    ...overrides,
  };
}

function exportOf(students: LegacyStudent[]): LegacyExport {
  return {
    format: "nsworkshop-legacy-export",
    version: 1,
    exportedAt: "2026-11-21T08:30:00+00:00",
    groups: [
      { legacyId: 16, name: "Grup 1", day: "Cumartesi", dayOfWeek: 6 },
      { legacyId: 17, name: "Grup 2", day: "Cumartesi", dayOfWeek: 6 },
      { legacyId: 1, name: "Grup 1", day: "Pazartesi", dayOfWeek: 1 },
    ],
    products: [
      { legacyId: 5, name: "30/40", type: "tuval", price: 50000 },
      { legacyId: 6, name: "Fırça seti", type: "fırça", price: 0 },
    ],
    students,
  };
}

function decisions(entries: Partial<ReviewDecisions["students"][number]>[]): ReviewDecisions {
  return {
    format: "nsworkshop-review-decisions",
    version: 1,
    reviewedAt: "2026-11-25T10:00",
    students: entries.map((entry) => ({
      legacyId: 1,
      status: "ACTIVE",
      leftMonth: null,
      courseDebt: null,
      materialDebt: null,
      note: null,
      seenCourseDebt: 950000,
      seenMaterialDebt: 300000,
      ...entry,
    })),
  };
}

describe("buildImportPlan", () => {
  it("açık kalemleri ayrı ayrı ve eski toplamla aynı tutarda taşır", () => {
    const plan = buildImportPlan(exportOf([student()]), null);
    const [planned] = plan.students;

    expect(planned.entries).toHaveLength(4);
    expect(planned.entries.map((entry) => entry.amount)).toEqual([150000, 400000, 300000, 400000]);
    expect(plan.totals).toEqual({ legacyDebt: 1250000, course: 950000, material: 300000, imported: 1250000 });
    expect(planned.entries[0].description).toContain("(kalan kısım)");
    expect(planned.fullName).toBe("Ayşe Yılmaz");
    expect(planned.status).toBe("ACTIVE");
  });

  it("pasif öğrenciyi 'ayrıldı' olarak, borcuyla birlikte taşır", () => {
    const plan = buildImportPlan(exportOf([student({ isActive: false })]), null);
    expect(plan.students[0].status).toBe("LEFT");
    expect(plan.totals.imported).toBe(1250000);
  });

  it("ayrıldığı ay ve sonrasının kurs ücretini taşımaz, ürün borcuna dokunmaz", () => {
    const plan = buildImportPlan(exportOf([student()]), decisions([{ status: "LEFT", leftMonth: "2026-02" }]));
    const [planned] = plan.students;

    expect(planned.status).toBe("LEFT");
    expect(plan.totals.course).toBe(150000);
    expect(plan.totals.material).toBe(300000);
    expect(planned.auditMetadata.droppedFees).toEqual([
      { dateStart: "2026-02-03", amount: 400000 },
      { dateStart: "2026-03-03", amount: 400000 },
    ]);
  });

  it("elle yazılan doğru borcu kalemlerin yerine tek kayıt olarak yazar", () => {
    const plan = buildImportPlan(exportOf([student()]), decisions([{ courseDebt: 200000, materialDebt: 0 }]));
    const [planned] = plan.students;

    expect(planned.entries).toEqual([
      expect.objectContaining({ category: "COURSE", amount: 200000, date: "2026-11-21" }),
    ]);
    expect(plan.totals.imported).toBe(200000);
    expect(plan.conflicts).toEqual([]);
  });

  it("'Aktarma' seçilen öğrenciyi hiç taşımaz", () => {
    const plan = buildImportPlan(exportOf([student()]), decisions([{ status: "SKIP" }]));
    expect(plan.students).toEqual([]);
    expect(plan.skipped).toEqual([{ legacyId: 1, name: "Ayşe Yılmaz", debt: 1250000 }]);
    expect(plan.groups).toEqual([]);
  });

  it("kontrolden sonra borç değiştiyse elle yazılan düzeltmeyi kabul etmez", () => {
    const plan = buildImportPlan(
      exportOf([student()]),
      decisions([{ courseDebt: 200000, seenCourseDebt: 550000 }]),
    );
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]).toContain("Ayşe Yılmaz");
  });

  it("borç değişse de yalnızca durum kararı verilmişse durmaz", () => {
    const plan = buildImportPlan(exportOf([student()]), decisions([{ status: "PAUSED", seenCourseDebt: 1 }]));
    expect(plan.conflicts).toEqual([]);
    expect(plan.students[0].status).toBe("PAUSED");
  });

  it("kontrol listesinde olmayan öğrenciyi uyarıyla, olduğu gibi taşır", () => {
    const plan = buildImportPlan(exportOf([student(), student({ legacyId: 2 })]), decisions([{}]));
    expect(plan.students).toHaveLength(2);
    expect(plan.students[1].reviewed).toBe(false);
    expect(plan.warnings.some((warning) => warning.includes("eski ID 2"))).toBe(true);
  });

  it("yalnızca kullanılan grupları açar; içinde aktif öğrenci kalmayanı pasif açar", () => {
    const plan = buildImportPlan(
      exportOf([student(), student({ legacyId: 2, groupLegacyId: 17, isActive: false })]),
      null,
    );
    expect(plan.groups).toEqual([
      { legacyId: 16, dayOfWeek: 6, startTime: "10:00", endTime: "12:00", isActive: true },
      { legacyId: 17, dayOfWeek: 6, startTime: "13:00", endTime: "15:00", isActive: false },
    ]);
  });

  it("sığmayan iki telefon numarasını boşluksuz yazar", () => {
    const plan = buildImportPlan(exportOf([student({ contactInfo: "0545 635 52 22 / 0554 726 35 64" })]), null);
    expect(plan.students[0].phone).toBe("05456355222 / 05547263564");
    expect(plan.warnings.filter((warning) => warning.includes("iletişim"))).toEqual([]);
  });

  it("fiyatı sıfır olan ürünü taşımaz", () => {
    const plan = buildImportPlan(exportOf([student()]), null);
    expect(plan.products).toEqual([{ legacyId: 5, name: "30/40 (tuval)", defaultPrice: 50000 }]);
  });
});

describe("productName", () => {
  it("türü adın içinde geçmiyorsa ekler", () => {
    expect(productName("BRONS 20", "fırça")).toBe("BRONS 20 (fırça)");
    expect(productName("Yağ", "yağ")).toBe("Yağ");
    expect(productName("tuval", null)).toBe("tuval");
  });
});
