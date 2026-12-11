import { NextRequest, NextResponse } from "next/server";
import * as sendLog from "@/lib/sendLog";
import { settings } from "@/lib/config";
import { getPeakClient, PeakAPIError } from "@/lib/peakClient";

export const maxDuration = 60;

/**
 * รับผล 'ออกใบจริง' แบบ async ที่ PEAK/INET ยิงกลับมา (ต้องเป็น public URL)
 * ตั้งค่าให้ส่ง URL นี้ตอนยิง e-tax ผ่าน ETAX_CALLBACK_URL ใน .env หรือ field callbackUrl
 * บันทึกทุก payload ลง etax_callback.jsonl เพื่อดูผลการออกใบจริงย้อนหลัง
 *
 * PEAK ส่ง keyReference กลับมาใน HTTP header 'Key-Reference' (ไม่ใช่ใน body)
 * เราตั้ง keyReference = code ตอนส่ง จึงผูกผล callback กับใบได้จาก header นี้
 */
export async function POST(req: NextRequest) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let payload: any;
  try {
    payload = await req.json();
  } catch {
    payload = await req.text();
  }

  // code ของใบ: PEAK ส่งใน header Key-Reference; ถ้า forward ผ่าน Power Automate
  // อาจใส่มาใน body แทน (keyReference/code) ก็รับได้
  let keyReference = req.headers.get("key-reference") ?? "";
  if (!keyReference && typeof payload === "object" && payload !== null) {
    keyReference = String(payload.keyReference || payload.code || "");
  }
  await sendLog.recordCallback(payload, keyReference);

  // ผลออกใบจริงจาก INET เป็นตัวตัดสินสถานะสุดท้าย: resCode 200 = ออกใบสำเร็จ,
  // อื่น ๆ (เช่น 303 Incomplete) = ล้มเหลว -> บันทึกทับสถานะ "รับคำขอ" ตอนส่ง
  if (
    keyReference &&
    typeof payload === "object" &&
    payload !== null &&
    payload.resCode !== undefined &&
    payload.resCode !== null
  ) {
    const resCode = String(payload.resCode);
    const success = resCode === "200";
    let desc = payload.resDesc ?? "";
    const err = payload.resError ?? {};
    if (err && Object.keys(err).length) {
      desc = `${desc} (eTaxErrorType=${err.eTaxErrorType}: ${err.message})`;
    }
    // ออกใบสำเร็จ (resCode 200) จะมี field `eTaxInvoice` แนบลิงก์เอกสารจริงมาด้วย
    const eTaxInvoice = payload.eTaxInvoice ?? {};
    await sendLog.record(keyReference, success, resCode, desc, "callback", {
      documents: {
        pdfUrl: eTaxInvoice.pdfDocument,
        pdfA3Url: eTaxInvoice.pdfA3Document,
        xmlUrl: eTaxInvoice.xmlDocument,
      },
    });
    // PEAK↔INET ขัดข้องชั่วคราว (600/500) — ใบยังไม่ออกจริง ข้อมูลไม่ผิด → ส่งซ้ำให้อัตโนมัติ
    // จำกัด AUTO_RETRY_MAX ครั้ง/24 ชม. (ปิดด้วย AUTO_RETRY_MAX=0) ครั้งถัดไปจะเว้นเท่ากับเวลาที่
    // INET ใช้ตอบ callback (หลายนาที) จึงเป็น backoff ในตัว ไม่ยิงถี่ซ้ำตอน INET ยังล่ม
    if (!success && (resCode === "600" || resCode === "500")) {
      await autoRetry(keyReference);
    }
  }
  return NextResponse.json({ ok: true });
}

async function autoRetry(code: string): Promise<void> {
  const max = process.env.AUTO_RETRY_MAX === undefined ? 3 : Number(process.env.AUTO_RETRY_MAX) || 0;
  if (max <= 0 || !settings.ETAX_CALLBACK_URL) return;
  try {
    const st = await sendLog.retryState(code);
    // fails รวมครั้งที่เพิ่งบันทึกไปแล้ว: ครั้งที่ 1 ที่ล้มเหลว -> fails=1 -> ส่งซ้ำได้อีก max ครั้ง
    if (st.issued || st.transientFails > max) return;
    // 500 ซ้ำ ≥3 ครั้งกับใบเดิม = ปัญหาเฉพาะใบนั้นใน PEAK (ไม่ใช่ INET ล่มชั่วคราว) หยุดส่งซ้ำ
    // ให้คนตามกับ PEAK Support ต่อ (เช่น RE26113841)
    if (st.fails500 >= 3) return;
    await new Promise((r) => setTimeout(r, 3000));
    const resp = await getPeakClient().sendEtaxInvoice({
      code,
      callbackUrl: settings.ETAX_CALLBACK_URL,
      keyReference: code,
    });
    await sendLog.record(code, true, String(resp.resCode ?? "200"), `${resp.resDesc ?? "Success"} (auto-retry ${st.transientFails}/${max})`, "accepted");
  } catch (exc) {
    // ล้มเหลวตอนส่งซ้ำ ไม่กระทบการตอบ callback — ผู้ใช้ยังกดส่งซ้ำเองได้
    if (exc instanceof PeakAPIError) {
      await sendLog.record(code, false, "", `auto-retry ไม่สำเร็จ: ${exc.message}`).catch(() => {});
    } else {
      console.error("auto-retry error", exc);
    }
  }
}

/** ดูผล callback (ผลออกใบจริงจาก INET) ที่บันทึกไว้ (ใหม่สุดอยู่บน) */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const limit = parseInt(searchParams.get("limit") ?? "200", 10);
  return NextResponse.json({ entries: await sendLog.recentCallbacks(limit) });
}
