import { NextRequest, NextResponse } from "next/server";
import { settings } from "@/lib/config";
import { getPeakClient, PeakAPIError } from "@/lib/peakClient";
import { fetchApprovedCodes, mapWithConcurrency, type ContactType } from "@/lib/receipts";
import * as sendLog from "@/lib/sendLog";

interface SendResult {
  code: string;
  success: boolean;
  skipped?: boolean;
  message: string;
}

/**
 * ขั้นที่ 3: ส่ง e-tax ทีละใบตาม code ที่เลือก
 * - ข้ามใบที่เคยส่งสำเร็จแล้ว (ยกเว้น force=true)
 * - ข้ามใบที่ยังไม่อนุมัติเอกสาร (Draft) — ตรวจซ้ำเสมอที่นี่ ไม่ว่าฝั่ง client จะกรองมาก่อน
 *   หรือไม่ (แหล่งความจริงเดียว)
 * - บันทึกทุกการส่งลงตาราง send_log (Postgres)
 *
 * หมายเหตุ: เดิมเคยเช็คสถานะชำระเงิน (remainAmount) ด้วย แต่ถอดออกแล้ว — remainAmount
 * ของ GET /Receipts?code= ไม่อัปเดตให้ทันแม้มี paidPayments บันทึกครบวันเดียวกับที่จ่ายจริง
 * (เจอ 2 เคสติดกัน: RE26072241, RE26072955) ทำให้บล็อกใบที่จ่ายแล้วผิด ๆ
 *
 * contacts (ไม่บังคับ): map code -> {name, type} ที่ client แนบมาให้ (จากข้อมูล contact ที่
 * ตารางหลักดึงมาแล้วตอน /api/fetch) — บันทึกลง send_log เก็บไว้แสดงย้อนหลัง เพราะใบที่ส่ง
 * สำเร็จแล้วตอนนี้ไม่ถูกดึง contact ซ้ำอีก (ดู lib/receipts.ts) ไม่งั้นชื่อ/ประเภทจะหายไปเลย
 */
// อาจเลือกส่งหลายสิบใบพร้อมกัน แต่ละใบมีเช็ค Approve ก่อนเสมอ (ยิง API เพิ่ม) — ค่า default
// ของ Vercel สั้นเกินไปถ้าเลือกจำนวนมาก
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const body = await req.json();
  const codes: string[] = body.codes ?? [];
  const force: boolean = body.force ?? false;
  const callbackUrl: string = body.callbackUrl || settings.ETAX_CALLBACK_URL;
  const contacts: Record<string, { name?: string; type?: ContactType }> =
    body.contacts && typeof body.contacts === "object" ? body.contacts : {};

  const issuedDates: Record<string, string> =
    body.issuedDates && typeof body.issuedDates === "object" ? body.issuedDates : {};

  const results: SendResult[] = [];
  const already = force ? new Set<string>() : await sendLog.sentCodes();
  // ใบที่เพิ่งส่งและยังรอ callback จาก INET (<90 นาที) — ห้ามส่งซ้ำแม้ force เพราะเสี่ยงออกใบซ้ำ
  const pendingSet = await sendLog.pendingRecently(codes, 90);
  const client = getPeakClient();

  // แคช approvedCodes รายวัน กันยิง /Receipts/list?status=3 ซ้ำเวลามีหลายใบออกวันเดียวกัน
  const approvedCodesByDay = new Map<string, Promise<Set<string>>>();
  const approvedCodesForDay = (day: string): Promise<Set<string>> => {
    let p = approvedCodesByDay.get(day);
    if (!p) {
      p = fetchApprovedCodes(client, day, day);
      approvedCodesByDay.set(day, p);
    }
    return p;
  };

  // ส่งขนานแบบจำกัดจำนวน — มากเกินไปจะเจอ resCode 600 จาก PEAK
  const sendWorkers = Math.max(1, Number(process.env.SEND_WORKERS) || 4);

  try {
    const perCode = await mapWithConcurrency(codes, sendWorkers, async (code): Promise<SendResult> => {
      if (already.has(code)) {
        return { code, success: false, skipped: true, message: "ข้าม: เคยส่งสำเร็จแล้ว" };
      }
      if (pendingSet.has(code)) {
        return {
          code,
          success: false,
          skipped: true,
          message: "ข้าม: เพิ่งส่งและกำลังรอผลจาก INET (ปกติ 20–70 นาที) — รอครบ 90 นาทีก่อนส่งซ้ำ",
        };
      }
      try {
        // ตรวจซ้ำที่นี่เสมอก่อนส่งจริง: อนุมัติแล้วหรือยัง — ไม่พึ่งพาผลตรวจจาก /api/fetch
        // ฝั่ง client เพราะอาจเป็นข้อมูลเก่าหรือถูกเรียกตรงจาก API
        //
        // หมายเหตุ: ฟิลด์ status ใน GET /Receipts?code= เชื่อถือไม่ได้สำหรับเลขที่ใช้ซ้ำ
        // (คืน "Draft" ผิดทั้งที่อนุมัติแล้วจริง) จึงต้องใช้ list status param แทนเสมอ
        // ไม่ใช้ receipt.status ตรง ๆ
        // issuedDate จาก client (แถวในตารางมีอยู่แล้ว) ช่วยตัด GET /Receipts?code= ออก —
        // ปลอดภัยเพราะยังต้องอยู่ใน list Approve ของวันนั้นจริง วันที่ผิด = ถูกข้าม
        let issuedDate = issuedDates[code];
        if (!issuedDate) issuedDate = (await client.getReceipt(code))?.issuedDate;
        const approvedSet = issuedDate ? await approvedCodesForDay(issuedDate) : new Set<string>();
        if (!issuedDate || !approvedSet.has(code)) {
          return { code, success: false, skipped: true, message: "ข้าม: เอกสารยังไม่อนุมัติ (Draft)" };
        }
      } catch (exc) {
        if (!(exc instanceof PeakAPIError)) throw exc;
        return { code, success: false, message: `ตรวจสถานะเอกสารไม่สำเร็จ: ${exc.message}` };
      }
      try {
        // keyReference = code -> PEAK ยิงกลับมาใน header Key-Reference ของ callback
        // ทำให้ผูกผลออกใบจริง (async) กับใบได้ (body ไม่มี code)
        const resp = await client.sendEtaxInvoice({ code, callbackUrl, keyReference: code });
        const resCode = String(resp.resCode ?? "200");
        const resDesc = resp.resDesc ?? "ส่งสำเร็จ";
        await sendLog.record(code, true, resCode, resDesc, "accepted", {
          contactName: contacts[code]?.name,
          contactType: contacts[code]?.type,
        });
        return { code, success: true, message: resDesc };
      } catch (exc) {
        if (!(exc instanceof PeakAPIError)) throw exc; // config ไม่ครบ -> 500 ทั้ง request
        await sendLog.record(code, false, "", exc.message);
        return { code, success: false, message: exc.message };
      }
    });
    results.push(...perCode);
  } catch (exc) {
    return NextResponse.json({ error: String((exc as Error).message ?? exc) }, { status: 500 });
  }

  return NextResponse.json({
    sent: results.filter((r) => r.success).length,
    skipped: results.filter((r) => r.skipped).length,
    failed: results.filter((r) => !r.success && !r.skipped).length,
    results,
  });
}
