// ยูทิลิตี้ฝั่ง client สำหรับแดชบอร์ด (ไม่พึ่ง server-only code)
import type { Row } from "@/lib/receipts";

export type { Row };

export type FilterBucket = "sent" | "await" | "error";
export type DisplayStatus = "sent" | "submitted" | "queued" | "error";

/**
 * แยกสาเหตุของแถวที่เป็น error ออกเป็น 2 กลุ่มที่ผู้ใช้ต้องทำต่างกัน:
 *   - "transient" : ระบบ PEAK/INET ขัดข้องชั่วคราว ข้อมูลใบไม่ผิด — กดส่งใหม่ได้เลย
 *   - "data"      : ข้อมูลลูกค้า (contact) ไม่ผ่าน ต้องแก้ใน PEAK แล้วรีเฟรชก่อนส่งใหม่
 */
export type EtaxErrorKind = "transient" | "data";

export interface EtaxStatusEntry {
  status: "issued" | "failed" | "pending" | "unknown";
  resCode: string;
  message: string;
  timestamp: string;
  pdfUrl?: string;
}

export interface Classified {
  filterBucket: FilterBucket;
  display: DisplayStatus;
  // ระบุเฉพาะเมื่อ filterBucket === "error"
  errorKind?: EtaxErrorKind;
}

/**
 * resCode จาก callback/ผลส่ง ที่ถือว่าเป็น "ระบบขัดข้องชั่วคราว" ไม่ใช่ปัญหาข้อมูลใบ:
 *   600 = "API Queue Service Authen Error" (PEAK auth เข้าคิวของ INET ไม่ผ่าน — เจอเป็นชุดใหญ่)
 *   500 = "PEAK internal server error. Please contact our support team"
 *   ""  = ส่งไม่ถึง PEAK ตั้งแต่แรก (network / ตรวจสถานะเอกสารไม่สำเร็จ) — ลองใหม่ได้
 * ที่เหลือ (เช่น 303 Send E-Tax Invoice Incomplete + eTaxErrorType) = INET ตีกลับเพราะ
 * ข้อมูล contact ไม่ถูกต้อง แม้ pre-check ฝั่งเราจะผ่าน — ต้องแก้ข้อมูลก่อน
 */
const TRANSIENT_RES_CODES = new Set(["600", "500", ""]);

export function etaxErrorKind(es: EtaxStatusEntry | undefined): EtaxErrorKind {
  if (es?.status === "failed") {
    return TRANSIENT_RES_CODES.has(String(es.resCode ?? "")) ? "transient" : "data";
  }
  // ไม่มีผลส่งจริง -> error มาจาก pre-check contact เท่านั้น
  return "data";
}

/**
 * จัดกลุ่มแถวเป็น 3 สถานะจริง: sent (ส่งสำเร็จ — รวม "submitted" ที่ PEAK รับคำขอแล้ว
 * resCode 200 ทันทีตอนส่ง กับ "sent" ที่ INET ยืนยันออกใบจริงแล้วทาง callback) / await
 * (ผ่านตรวจ ยังไม่เคยส่ง) / error (ไม่ผ่านตรวจสอบ contact หรือส่ง/ออกใบล้มเหลว)
 *
 * เดิม "รอ callback" (es.status==="pending") นับเป็น await/แสดง Pending (เหลือง) แต่ผู้ใช้
 * แจ้งว่ารอ callback จาก INET ช้ามาก อยากรู้ทันทีว่าส่งออกไปแล้ว — จึงนับเป็น sent bucket
 * (ขึ้น badge "Sent" ทันทีที่ PEAK ตอบรับ) แต่ยัง distinct ด้วย display="submitted" (สี
 * ต่างจาก "sent" ที่ยืนยันแล้วจริง) ไว้เผื่อ INET ปฏิเสธทีหลัง จะได้กลับไปเป็น error ได้
 * (ไม่ได้ล็อกเป็น sent ถาวรจนกว่าจะมี callback จริง — แค่ presentation ไม่ใช่ข้อมูลจริงเปลี่ยน)
 *
 * สำคัญ: ต้องเช็ค es.status==="issued" (ยืนยันออกใบสำเร็จแล้วจริง จาก callback หรือกดยืนยัน
 * มือ) "ก่อน" เช็ค row.valid เสมอ — row.valid สะท้อนผลตรวจสอบข้อมูล ณ ตอนดึงครั้งนี้เท่านั้น
 * ถ้าใบไหนเคยออกสำเร็จไปแล้วจริง แต่ข้อมูล ณ ตอนนี้ดันตรวจแล้วไม่ผ่าน (เช่น contact ถูกแก้ไข
 * ข้อมูลหลังจากส่งไปแล้ว) ก็ต้องยังโชว์ "Sent" อยู่ดี เพราะสิ่งที่เกิดขึ้นจริงคือออกใบไปแล้ว
 * ไม่ควรถูกข้อมูลปัจจุบันมาทำให้กลายเป็น Error ย้อนหลัง
 */
export function classifyRow(row: Row, es: EtaxStatusEntry | undefined): Classified {
  const st = es?.status;
  if (st === "issued") return { filterBucket: "sent", display: "sent" };
  if (!row.valid) return { filterBucket: "error", display: "error", errorKind: "data" };
  if (st === "pending") return { filterBucket: "sent", display: "submitted" };
  if (st === "failed") return { filterBucket: "error", display: "error", errorKind: etaxErrorKind(es) };
  return { filterBucket: "await", display: "queued" };
}

export const fmtAmount = (n: unknown) =>
  typeof n === "number"
    ? n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "-";

export function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
export function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
export function parseYMD(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
export function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

const TH_MON_SHORT = [
  "ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.",
  "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค.",
];
const TH_DOW = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัส", "ศุกร์", "เสาร์"];

export function thaiLong(d: Date): string {
  return `วัน${TH_DOW[d.getDay()]}ที่ ${d.getDate()} ${TH_MON_SHORT[d.getMonth()]} ${d.getFullYear() + 543}`;
}
export function thaiShort(d: Date): string {
  return `${d.getDate()} ${TH_MON_SHORT[d.getMonth()]} ${(d.getFullYear() + 543).toString().slice(-2)}`;
}
