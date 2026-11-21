import type { Prisma } from "../../lib/generated/prisma/client";

// Gerçek veri aktarılmadan önce canlıdaki deneme kayıtlarını temizler.
// Atölye sahibi ve personel hesapları, ayarlar ve bunlara ait işlem geçmişi
// kalır; öğrenciler ve onlara bağlı her şey, gruplar ve ürünler silinir.
//
// Finans defterinin "silinmez" kuralının tek istisnası budur ve yalnızca
// import-legacy.ts --sifirla ile, gerçek veri girilmeden önce bir kez çalışır.

const KEPT_AUDIT_ACTIONS = [
  "WORKSHOP_SETUP",
  "STAFF_CREATED",
  "STAFF_UPDATED",
  "STAFF_PASSWORD_RESET",
  "STAFF_DELETED",
  "SETTINGS_UPDATED",
  "PASSWORD_CHANGED",
];

export type ResetCounts = Record<string, number>;

export async function countTestData(db: Prisma.TransactionClient): Promise<ResetCounts> {
  // Sırayla: tek bağlantılı yerel veritabanı (prisma dev) eşzamanlı sorguda bağlantıyı kesiyor.
  return {
    öğrenci: await db.studentProfile.count(),
    grup: await db.lessonGroup.count(),
    ürün: await db.product.count(),
    dönem: await db.studentPeriod.count(),
    ödeme: await db.payment.count(),
    "finans kaydı": await db.financialTransaction.count(),
    "malzeme satışı": await db.materialSale.count(),
    "işlem geçmişi kaydı": await db.auditLog.count({ where: removableAuditWhere }),
  };
}

const removableAuditWhere = {
  OR: [{ action: { notIn: KEPT_AUDIT_ACTIONS } }, { actor: { role: "STUDENT" as const } }],
} satisfies Prisma.AuditLogWhereInput;

export async function resetTestData(tx: Prisma.TransactionClient): Promise<void> {
  await tx.auditLog.deleteMany({ where: removableAuditWhere });
  // Ters kayıtlar orijinaline bağlı; önce onlar silinir.
  await tx.financialTransaction.deleteMany({ where: { reversedTransactionId: { not: null } } });
  await tx.financialTransaction.deleteMany({});
  await tx.payment.deleteMany({});
  await tx.materialSale.deleteMany({});
  await tx.periodLesson.deleteMany({});
  await tx.studentPeriod.deleteMany({});
  await tx.studentPhoto.deleteMany({});
  await tx.studentProfile.deleteMany({});
  await tx.user.deleteMany({ where: { role: "STUDENT" } });
  await tx.lessonGroup.deleteMany({});
  await tx.product.deleteMany({});
}
