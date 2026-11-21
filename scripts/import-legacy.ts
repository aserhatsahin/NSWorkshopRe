import "dotenv/config";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "../lib/generated/prisma/client";
import {
  buildImportPlan,
  legacyExportSchema,
  reviewDecisionsSchema,
  type ImportPlan,
  type ReviewDecisions,
} from "./legacy-import/plan";
import { countTestData, resetTestData } from "./legacy-import/reset";

// Eski sistemin verisini yeni veritabanına aktarır. Kullanım ve adımlar:
// docs/eski-veri-aktarimi.md
//
//   npm run import:legacy -- --veri legacy-export.json --kararlar review-decisions.json
//       -> deneme: ne yapılacağını gösterir, hiçbir şey yazmaz
//   ... --sifirla   -> önce canlıdaki deneme öğrencilerini, grupları ve ürünleri siler
//   ... --uygula    -> gerçekten yazar (tek transaction: ya hepsi ya hiçbiri)

const USAGE = `Kullanım:
  npm run import:legacy -- --veri <legacy-export.json> --kararlar <review-decisions.json> [--sifirla] [--uygula]
  npm run import:legacy -- --veri <legacy-export.json> --kontrolsuz [--sifirla] [--uygula]   (yalnızca yerel deneme)`;

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf-8"));
}

function lira(kurus: number): string {
  return new Intl.NumberFormat("tr-TR", { style: "currency", currency: "TRY" }).format(kurus / 100);
}

// Saat dilimi kaymasıyla tarih bir gün geri düşmesin diye öğlen (TR) alınır.
function atNoon(isoDate: string): Date {
  return new Date(`${isoDate}T09:00:00.000Z`);
}

function describeTarget(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return "(adres okunamadı)";
  }
}

function printPlan(plan: ImportPlan): void {
  const byStatus = (status: string) => plan.students.filter((student) => student.status === status).length;
  console.log("\nAktarılacaklar:");
  console.log(
    `  ${plan.students.length} öğrenci (aktif ${byStatus("ACTIVE")}, dondurulmuş ${byStatus("PAUSED")}, ayrıldı ${byStatus("LEFT")})`,
  );
  console.log(`  ${plan.groups.length} grup (${plan.groups.filter((group) => group.isActive).length} aktif)`);
  console.log(`  ${plan.products.length} ürün`);
  console.log(`  ${plan.students.filter((student) => student.photoBase64).length} fotoğraf`);
  console.log(`  ${plan.students.reduce((total, student) => total + student.entries.length, 0)} borç kaydı`);
  if (plan.skipped.length > 0) {
    console.log(`  Aktarılmayacak (kontrol listesinde "Aktarma"): ${plan.skipped.map((s) => s.name).join(", ")}`);
  }
  console.log("\nBorç:");
  console.log(`  Eski sistemdeki toplam  : ${lira(plan.totals.legacyDebt)}`);
  console.log(`  Aktarılacak kurs borcu  : ${lira(plan.totals.course)}`);
  console.log(`  Aktarılacak ürün borcu  : ${lira(plan.totals.material)}`);
  console.log(`  Aktarılacak toplam      : ${lira(plan.totals.imported)}`);
  const unreviewed = plan.students.filter((student) => !student.reviewed).length;
  if (unreviewed > 0) {
    console.log(`  (${unreviewed} öğrenci kontrol listesinden geçmedi)`);
  }
  for (const warning of plan.warnings) {
    console.log(`UYARI: ${warning}`);
  }
}

async function writePlan(tx: Prisma.TransactionClient, plan: ImportPlan, actorId: string): Promise<void> {
  const groupIds = new Map<number, string>();
  const groups = plan.groups.map((group) => {
    const id = randomUUID();
    groupIds.set(group.legacyId, id);
    return { id, dayOfWeek: group.dayOfWeek, startTime: group.startTime, endTime: group.endTime, isActive: group.isActive };
  });
  await tx.lessonGroup.createMany({ data: groups });

  await tx.product.createMany({
    data: plan.products.map((product) => ({ name: product.name, defaultPrice: product.defaultPrice })),
  });

  const users: Prisma.UserCreateManyInput[] = [];
  const profiles: Prisma.StudentProfileCreateManyInput[] = [];
  const photos: Prisma.StudentPhotoCreateManyInput[] = [];
  const transactions: Prisma.FinancialTransactionCreateManyInput[] = [];
  const audits: Prisma.AuditLogCreateManyInput[] = [];
  const expectedDebt = new Map<string, number>();

  for (const student of plan.students) {
    const userId = randomUUID();
    const studentId = randomUUID();
    const registeredAt = student.registeredOn ? atNoon(student.registeredOn) : new Date();
    // Giriş kimliği ve şifre verilmez; personel gerekirse Bilgiler sekmesinden ekler.
    users.push({ id: userId, role: "STUDENT", createdAt: registeredAt });
    profiles.push({
      id: studentId,
      userId,
      fullName: student.fullName,
      phone: student.phone,
      guardianName: student.guardianName,
      status: student.status,
      defaultGroupId: student.groupLegacyId !== null ? (groupIds.get(student.groupLegacyId) ?? null) : null,
      customPrice: student.customPrice,
      createdAt: registeredAt,
    });
    if (student.photoBase64) {
      photos.push({
        studentId,
        data: new Uint8Array(Buffer.from(student.photoBase64, "base64")),
        mimeType: "image/jpeg",
      });
    }
    for (const entry of student.entries) {
      transactions.push({
        studentId,
        type: "MANUAL_CHARGE",
        category: entry.category,
        amount: entry.amount,
        description: entry.description,
        createdById: actorId,
        createdAt: atNoon(entry.date),
      });
    }
    expectedDebt.set(
      studentId,
      student.entries.reduce((total, entry) => total + entry.amount, 0),
    );
    audits.push({
      actorId,
      action: "STUDENT_IMPORTED",
      targetStudentId: studentId,
      metadata: student.auditMetadata as Prisma.InputJsonValue,
    });
  }

  await tx.user.createMany({ data: users });
  await tx.studentProfile.createMany({ data: profiles });
  if (photos.length > 0) {
    await tx.studentPhoto.createMany({ data: photos });
  }
  await tx.financialTransaction.createMany({ data: transactions });
  await tx.auditLog.createMany({ data: audits });

  // Yazılanı yeniden okuyup planla karşılaştır; tutmazsa her şey geri alınır.
  const totals = await tx.financialTransaction.groupBy({
    by: ["studentId"],
    where: { studentId: { in: [...expectedDebt.keys()] } },
    _sum: { amount: true },
  });
  const written = new Map(totals.map((row) => [row.studentId, row._sum.amount ?? 0]));
  for (const [studentId, expected] of expectedDebt) {
    if ((written.get(studentId) ?? 0) !== expected) {
      throw new Error(`Doğrulama başarısız: ${studentId} borcu ${written.get(studentId)} yazıldı, ${expected} bekleniyordu`);
    }
  }
  const studentCount = await tx.studentProfile.count({ where: { id: { in: profiles.map((p) => p.id!) } } });
  if (studentCount !== plan.students.length) {
    throw new Error(`Doğrulama başarısız: ${studentCount} öğrenci yazıldı, ${plan.students.length} bekleniyordu`);
  }
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      veri: { type: "string" },
      kararlar: { type: "string" },
      kontrolsuz: { type: "boolean", default: false },
      sifirla: { type: "boolean", default: false },
      uygula: { type: "boolean", default: false },
    },
  });

  if (!values.veri || (!values.kararlar && !values.kontrolsuz)) {
    console.error(USAGE);
    return 2;
  }

  const data = legacyExportSchema.parse(readJson(values.veri));
  let decisions: ReviewDecisions | null = null;
  if (values.kararlar) {
    decisions = reviewDecisionsSchema.parse(readJson(values.kararlar));
  }

  const plan = buildImportPlan(data, decisions);
  console.log(`Eski sistem verisi: ${data.exportedAt}${decisions ? ` · kontrol listesi: ${decisions.reviewedAt}` : " · KONTROLSÜZ"}`);
  printPlan(plan);

  if (plan.conflicts.length > 0) {
    console.error("\nAktarım durduruldu, kontrol listesi bu öğrenciler için yeniden gözden geçirilmeli:");
    for (const conflict of plan.conflicts) {
      console.error(`  - ${conflict}`);
    }
    return 1;
  }

  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL tanımlı değil (.env dosyasına ekle)");
    return 2;
  }
  console.log(`\nVeritabanı: ${describeTarget(url)}`);

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const owner = await prisma.user.findFirst({
      where: { role: "OWNER", isActive: true },
      orderBy: { createdAt: "asc" },
      select: { id: true, staffProfile: { select: { fullName: true } } },
    });
    if (!owner) {
      console.error("Veritabanında atölye sahibi hesabı yok. Önce /setup ile kurulum yapılmalı.");
      return 1;
    }
    console.log(`Kayıtları yapan: ${owner.staffProfile?.fullName ?? owner.id} (atölye sahibi)`);

    if ((await prisma.auditLog.count({ where: { action: "STUDENT_IMPORTED" } })) > 0) {
      console.error("Bu veritabanına eski veri daha önce aktarılmış. İkinci kez aktarılmaz.");
      return 1;
    }

    const existing = await countTestData(prisma);
    const hasExisting = Object.values(existing).some((count) => count > 0);
    if (hasExisting) {
      const summary = Object.entries(existing)
        .filter(([, count]) => count > 0)
        .map(([name, count]) => `${count} ${name}`)
        .join(", ");
      if (!values.sifirla) {
        console.error(`\nVeritabanında zaten kayıt var: ${summary}.`);
        console.error("Deneme verisiyse --sifirla ile önce temizlenebilir.");
        return 1;
      }
      const names = await prisma.studentProfile.findMany({ select: { fullName: true }, orderBy: { fullName: "asc" } });
      console.log(`\n--sifirla: şunlar SİLİNECEK: ${summary}`);
      if (names.length > 0) {
        console.log(`  Silinecek öğrenciler: ${names.map((n) => n.fullName).join(", ")}`);
      }
      console.log("  Atölye sahibi ve personel hesapları ile ayarlar kalır.");
    }

    if (!values.uygula) {
      console.log("\nDENEME: hiçbir şey yazılmadı. Yazmak için aynı komutu --uygula ile çalıştır.");
      return 0;
    }

    const started = Date.now();
    await prisma.$transaction(
      async (tx) => {
        if (hasExisting) {
          await resetTestData(tx);
        }
        await writePlan(tx, plan, owner.id);
      },
      { maxWait: 60_000, timeout: 600_000 },
    );
    console.log(`\nTAMAMLANDI (${Math.round((Date.now() - started) / 1000)} sn). Veriler yazıldı ve doğrulandı.`);
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
