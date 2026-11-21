import { z } from "zod";

// Eski PHP/MySQL sistemden alınan verinin (NSWorkshop deposundaki
// migration/export.php) ve atölye sahibinin borç kontrolü kararlarının
// (migration/read_review.py) yeni şemaya nasıl taşınacağını hesaplar.
// Veritabanına dokunmaz; yazımı import-legacy.ts yapar.
//
// Eski sistemde ödeme geçmişi tutulmuyordu: ödeme alınınca kalemin tutarı
// düşürülüp "ödendi" işaretleniyordu. Bu yüzden taşınabilen finans bilgisi
// yalnızca açık (ödenmemiş) kalemlerdir; her biri ledger'a ayrı bir
// MANUAL_CHARGE olarak yazılır.

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const kurus = z.number().int();

const legacyFee = z.object({
  legacyId: z.number().int(),
  dateStart: isoDate,
  dateEnd: isoDate,
  paid: z.boolean(),
  remaining: kurus.nonnegative(),
});

const legacyPurchase = z.object({
  legacyId: z.number().int(),
  productLegacyId: z.number().int(),
  productName: z.string(),
  date: isoDate,
  paid: z.boolean(),
  remaining: kurus.nonnegative(),
});

const legacyStudent = z.object({
  legacyId: z.number().int(),
  name: z.string(),
  guardianName: z.string().nullable(),
  contactInfo: z.string().nullable(),
  courseStart: isoDate.nullable(),
  activeSince: isoDate.nullable(),
  monthlyFee: kurus.nonnegative(),
  totalDebt: kurus,
  groupLegacyId: z.number().int().nullable(),
  isActive: z.boolean(),
  photo: z.object({ mimeType: z.literal("image/jpeg"), base64: z.string().min(1) }).nullable(),
  fees: z.array(legacyFee),
  purchases: z.array(legacyPurchase),
});

export const legacyExportSchema = z.object({
  format: z.literal("nsworkshop-legacy-export"),
  version: z.literal(1),
  exportedAt: z.string(),
  groups: z.array(
    z.object({
      legacyId: z.number().int(),
      name: z.string(),
      day: z.string(),
      dayOfWeek: z.number().int().min(0).max(6),
    }),
  ),
  products: z.array(
    z.object({
      legacyId: z.number().int(),
      name: z.string(),
      type: z.string().nullable(),
      price: kurus.nonnegative(),
    }),
  ),
  students: z.array(legacyStudent),
});

export type LegacyExport = z.infer<typeof legacyExportSchema>;
export type LegacyStudent = z.infer<typeof legacyStudent>;

export const DECISION_STATUSES = ["ACTIVE", "PAUSED", "LEFT", "SKIP"] as const;

export const reviewDecisionsSchema = z.object({
  format: z.literal("nsworkshop-review-decisions"),
  version: z.literal(1),
  reviewedAt: z.string(),
  students: z.array(
    z.object({
      legacyId: z.number().int(),
      status: z.enum(DECISION_STATUSES),
      // "2026-03": bu aydan itibaren yazılmış kurs ücretleri taşınmaz.
      leftMonth: z
        .string()
        .regex(/^\d{4}-\d{2}$/)
        .nullable(),
      // Atölye sahibinin yazdığı doğru borç; null ise sistemdeki taşınır.
      courseDebt: kurus.nonnegative().nullable(),
      materialDebt: kurus.nonnegative().nullable(),
      note: z.string().nullable(),
      // Kontrol listesinde gördüğü tutarlar. Aktarım günü tutar değiştiyse
      // (araya ödeme girdiyse) elle yazılan düzeltme bayatlamış olabilir.
      seenCourseDebt: kurus,
      seenMaterialDebt: kurus,
    }),
  ),
});

export type ReviewDecisions = z.infer<typeof reviewDecisionsSchema>;
export type Decision = ReviewDecisions["students"][number];

export type StudentStatusCode = "ACTIVE" | "PAUSED" | "LEFT";

// Eski sistemde grupların saati yoktu; geçici saatler verilir, atölye
// sahibi gerçeklerini Gruplar sayfasından düzeltir.
export const DEFAULT_GROUP_TIMES: Record<string, { startTime: string; endTime: string }> = {
  "Grup 1": { startTime: "10:00", endTime: "12:00" },
  "Grup 2": { startTime: "13:00", endTime: "15:00" },
  "Grup 3": { startTime: "16:00", endTime: "18:00" },
};

export type PlannedGroup = {
  legacyId: number;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isActive: boolean;
};

export type PlannedProduct = { legacyId: number; name: string; defaultPrice: number };

export type PlannedEntry = {
  category: "COURSE" | "MATERIAL";
  amount: number;
  description: string;
  // Kalemin eski sistemdeki tarihi; ledger kronolojik görünsün diye.
  date: string;
};

export type PlannedStudent = {
  legacyId: number;
  fullName: string;
  phone: string | null;
  guardianName: string | null;
  status: StudentStatusCode;
  groupLegacyId: number | null;
  customPrice: number | null;
  registeredOn: string | null;
  photoBase64: string | null;
  entries: PlannedEntry[];
  reviewed: boolean;
  auditMetadata: Record<string, unknown>;
};

export type ImportPlan = {
  groups: PlannedGroup[];
  products: PlannedProduct[];
  students: PlannedStudent[];
  skipped: { legacyId: number; name: string; debt: number }[];
  // Aktarımı durduran sorunlar: kontrol listesi yeniden gözden geçirilmeli.
  conflicts: string[];
  warnings: string[];
  totals: { legacyDebt: number; course: number; material: number; imported: number };
};

const PHONE_MAX = 30;

function cleanText(value: string | null): string | null {
  const cleaned = value?.replace(/\s+/g, " ").trim() ?? "";
  return cleaned === "" ? null : cleaned;
}

function formatDate(iso: string): string {
  const [year, month, day] = iso.split("-");
  return `${day}.${month}.${year}`;
}

function formatLira(amount: number): string {
  return `${(amount / 100).toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} TL`;
}

// "30/40" türü "tuval" -> "30/40 (tuval)". Tür adın içinde zaten geçiyorsa eklenmez.
export function productName(name: string, type: string | null): string {
  const cleanName = cleanText(name) ?? "İsimsiz ürün";
  const cleanType = cleanText(type);
  if (!cleanType || cleanName.toLocaleLowerCase("tr").includes(cleanType.toLocaleLowerCase("tr"))) {
    return cleanName.slice(0, 80);
  }
  return `${cleanName} (${cleanType})`.slice(0, 80);
}

function defaultStatus(student: LegacyStudent): StudentStatusCode {
  return student.isActive ? "ACTIVE" : "LEFT";
}

function courseEntries(student: LegacyStudent, leftMonth: string | null) {
  const cutoff = leftMonth ? `${leftMonth}-01` : null;
  const kept: PlannedEntry[] = [];
  const dropped: { dateStart: string; amount: number }[] = [];
  for (const fee of student.fees) {
    if (fee.paid || fee.remaining === 0) {
      continue;
    }
    if (cutoff && fee.dateStart >= cutoff) {
      dropped.push({ dateStart: fee.dateStart, amount: fee.remaining });
      continue;
    }
    const partial = student.monthlyFee > 0 && fee.remaining < student.monthlyFee;
    kept.push({
      category: "COURSE",
      amount: fee.remaining,
      description: `Eski sistem kurs ücreti: ${formatDate(fee.dateStart)} – ${formatDate(fee.dateEnd)}${partial ? " (kalan kısım)" : ""}`,
      date: fee.dateStart,
    });
  }
  return { kept, dropped };
}

function materialEntries(student: LegacyStudent): PlannedEntry[] {
  return student.purchases
    .filter((purchase) => !purchase.paid && purchase.remaining > 0)
    .map((purchase) => ({
      category: "MATERIAL" as const,
      amount: purchase.remaining,
      description: `Eski sistem malzeme: ${cleanText(purchase.productName) ?? "ürün"} (${formatDate(purchase.date)})`,
      date: purchase.date,
    }));
}

function sum(entries: readonly { amount: number }[]): number {
  return entries.reduce((total, entry) => total + entry.amount, 0);
}

function legacyDebts(student: LegacyStudent): { course: number; material: number } {
  return {
    course: sum(student.fees.filter((fee) => !fee.paid).map((fee) => ({ amount: fee.remaining }))),
    material: sum(student.purchases.filter((p) => !p.paid).map((p) => ({ amount: p.remaining }))),
  };
}

export function buildImportPlan(
  data: LegacyExport,
  decisions: ReviewDecisions | null,
  groupTimes: Record<string, { startTime: string; endTime: string }> = DEFAULT_GROUP_TIMES,
): ImportPlan {
  const conflicts: string[] = [];
  const warnings: string[] = [];
  const decisionById = new Map<number, Decision>();
  for (const decision of decisions?.students ?? []) {
    decisionById.set(decision.legacyId, decision);
  }
  const knownIds = new Set(data.students.map((student) => student.legacyId));
  for (const decision of decisions?.students ?? []) {
    if (!knownIds.has(decision.legacyId)) {
      warnings.push(`Kontrol listesindeki ${decision.legacyId} numaralı öğrenci eski sistemde artık yok; atlandı.`);
    }
  }

  const students: PlannedStudent[] = [];
  const skipped: ImportPlan["skipped"] = [];
  let legacyDebt = 0;

  for (const student of data.students) {
    legacyDebt += student.totalDebt;
    const name = cleanText(student.name) ?? `İsimsiz öğrenci ${student.legacyId}`;
    const label = `${name} (eski ID ${student.legacyId})`;
    const decision = decisionById.get(student.legacyId) ?? null;
    const current = legacyDebts(student);

    if (decisions && !decision) {
      warnings.push(`${label} kontrol listesinde yok (sonradan eklenmiş olabilir); olduğu gibi aktarılacak.`);
    }
    if (decision?.status === "SKIP") {
      skipped.push({ legacyId: student.legacyId, name, debt: student.totalDebt });
      continue;
    }

    if (decision && decision.courseDebt !== null && decision.seenCourseDebt !== current.course) {
      conflicts.push(
        `${label}: kontrolde kurs borcu ${formatLira(decision.seenCourseDebt)} görülmüştü, şimdi ${formatLira(current.course)}. ` +
          `Elle yazılan ${formatLira(decision.courseDebt)} hâlâ doğru mu?`,
      );
    }
    if (decision && decision.materialDebt !== null && decision.seenMaterialDebt !== current.material) {
      conflicts.push(
        `${label}: kontrolde ürün borcu ${formatLira(decision.seenMaterialDebt)} görülmüştü, şimdi ${formatLira(current.material)}. ` +
          `Elle yazılan ${formatLira(decision.materialDebt)} hâlâ doğru mu?`,
      );
    }

    const leftMonth = decision?.leftMonth ?? null;
    const course = courseEntries(student, leftMonth);
    let entries: PlannedEntry[] = [];
    const exportDay = data.exportedAt.slice(0, 10);

    // Elle yazılan borç, kalemlerin yerine tek kayıt olarak geçer; kalemlerin
    // kendisi audit kaydında saklanır.
    if (decision?.courseDebt != null) {
      if (decision.courseDebt > 0) {
        entries.push({
          category: "COURSE",
          amount: decision.courseDebt,
          description: "Eski sistemden devreden kurs borcu (atölye sahibi kontrol etti)",
          date: exportDay,
        });
      }
    } else {
      entries = entries.concat(course.kept);
    }

    const materials = materialEntries(student);
    if (decision?.materialDebt != null) {
      if (decision.materialDebt > 0) {
        entries.push({
          category: "MATERIAL",
          amount: decision.materialDebt,
          description: "Eski sistemden devreden malzeme borcu (atölye sahibi kontrol etti)",
          date: exportDay,
        });
      }
    } else {
      entries = entries.concat(materials);
    }
    entries.sort((a, b) => a.date.localeCompare(b.date));

    let phone = cleanText(student.contactInfo);
    // "0545 635 52 22 / 0554 726 35 64" gibi iki numara sığmazsa rakam
    // aralarındaki boşluklar atılır; yine sığmazsa kısaltılır.
    if (phone && phone.length > PHONE_MAX) {
      phone = phone.replace(/(\d)\s+(?=\d)/g, "$1");
    }
    if (phone && phone.length > PHONE_MAX) {
      warnings.push(`${label}: iletişim bilgisi ${PHONE_MAX} karakterden uzun, kısaltıldı ("${phone}").`);
      phone = phone.slice(0, PHONE_MAX);
    }

    const importedDebt = sum(entries);
    const note = cleanText(decision?.note ?? null);
    students.push({
      legacyId: student.legacyId,
      fullName: name.slice(0, 120),
      phone,
      guardianName: cleanText(student.guardianName)?.slice(0, 120) ?? null,
      status: decision ? decision.status : defaultStatus(student),
      groupLegacyId: student.groupLegacyId,
      customPrice: student.monthlyFee > 0 ? student.monthlyFee : null,
      registeredOn: student.courseStart,
      photoBase64: student.photo?.base64 ?? null,
      entries,
      reviewed: decision !== null,
      auditMetadata: {
        legacyId: student.legacyId,
        legacyStatus: student.isActive ? "Aktif" : "Pasif",
        courseStart: student.courseStart,
        activeSince: student.activeSince,
        monthlyFee: student.monthlyFee,
        legacyDebt: student.totalDebt,
        importedDebt,
        ...(leftMonth ? { leftMonth, droppedFees: course.dropped } : {}),
        ...(decision?.courseDebt != null ? { courseDebtOverride: decision.courseDebt, legacyCourseDebt: current.course } : {}),
        ...(decision?.materialDebt != null
          ? { materialDebtOverride: decision.materialDebt, legacyMaterialDebt: current.material }
          : {}),
        ...(note ? { note } : {}),
      },
    });
  }

  // Yalnızca aktarılan öğrencilerin kullandığı gruplar açılır. İçinde aktif
  // ya da dondurulmuş öğrenci kalmayan grup pasif açılır.
  const groupUse = new Map<number, boolean>();
  for (const student of students) {
    if (student.groupLegacyId === null) {
      continue;
    }
    const inUse = student.status === "ACTIVE" || student.status === "PAUSED";
    groupUse.set(student.groupLegacyId, (groupUse.get(student.groupLegacyId) ?? false) || inUse);
  }
  const groups: PlannedGroup[] = [];
  for (const group of data.groups) {
    if (!groupUse.has(group.legacyId)) {
      continue;
    }
    const times = groupTimes[group.name.trim()];
    if (!times) {
      conflicts.push(`"${group.day} – ${group.name}" grubu için saat tanımlı değil.`);
      continue;
    }
    groups.push({ legacyId: group.legacyId, dayOfWeek: group.dayOfWeek, ...times, isActive: groupUse.get(group.legacyId)! });
  }
  for (const student of students) {
    if (student.groupLegacyId !== null && !data.groups.some((group) => group.legacyId === student.groupLegacyId)) {
      warnings.push(`${student.fullName}: eski grubu (${student.groupLegacyId}) bulunamadı; grupsuz aktarılacak.`);
      student.groupLegacyId = null;
    }
  }

  const products = data.products.map((product) => ({
    legacyId: product.legacyId,
    name: productName(product.name, product.type),
    defaultPrice: product.price,
  }));
  for (const product of products) {
    if (product.defaultPrice <= 0) {
      warnings.push(`"${product.name}" ürününün fiyatı 0; aktarılmayacak.`);
    }
  }

  const all = students.flatMap((student) => student.entries);
  const courseTotal = sum(all.filter((entry) => entry.category === "COURSE"));
  const materialTotal = sum(all.filter((entry) => entry.category === "MATERIAL"));

  return {
    groups,
    products: products.filter((product) => product.defaultPrice > 0),
    students,
    skipped,
    conflicts,
    warnings,
    totals: { legacyDebt, course: courseTotal, material: materialTotal, imported: courseTotal + materialTotal },
  };
}
