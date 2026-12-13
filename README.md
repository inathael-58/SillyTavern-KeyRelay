# Key Relay

ส่วนเสริมสลับ API key อัตโนมัติสำหรับ **TauriTavern** และ **SillyTavern**

ออกแบบมาให้ทำงานเข้ากันได้เต็มรูปแบบกับทั้ง TauriTavern (iOS / iPad / Android / Desktop) และ SillyTavern (โฮสต์/เซิร์ฟเวอร์ปกติ) โดยไม่ต้องใช้ server plugin

## ทำไมตัวนี้ถึงทำงานบน TauriTavern ได้

ใน SillyTavern ปกติ เวลาติด error (`429`, `401/403`, `402`, `5xx`) เซิร์ฟเวอร์จะคืน HTTP error กลับมา แต่ใน **TauriTavern** แชทปกติ (ทั้งแบบ stream และไม่ stream) จะแปลง error จาก Rust เป็นคำตอบ HTTP 200 ที่มีข้อความ `[API Error]\n...` แทน ทำให้ส่วนเสริมสลับคีย์ทั่วไปมองว่าคำขอสำเร็จและไม่ยอมสลับคีย์

**Key Relay** ตรวจจับได้ทั้งสองแบบ:
- คำตอบ `[API Error]` ของ TauriTavern (ทั้งแบบ JSON และ SSE stream ทุกค่าย: OpenAI-compatible, Google Gemini/Vertex, Claude, Cohere)
- HTTP error และ JSON/SSE `{ error: ... }` ของ SillyTavern ปกติ
- กรณี Gemini ถูกบล็อกหรือคืนค่าว่าง (`PROHIBITED_CONTENT`, `Google Gemini API returned no candidate`, `Candidate text empty`)

เมื่อเจอปัญหาก่อนมีข้อความแสดง Key Relay จะยกเลิกคำขอที่พัง พักคีย์เดิม สลับไปคีย์สำรองที่พร้อมใช้ และลองส่งคำขอเดิมใหม่ให้ทันทีโดยไม่ขึ้น `[API Error]` ค้างในแชท

## ความสามารถหลัก

- **รองรับทุก Chat Completion provider ที่มีคีย์ใน Secret Manager** — Google AI Studio, OpenRouter, xAI (Grok), Z.AI (GLM), DeepSeek, Claude, OpenAI, Custom (OpenAI-compatible), Vertex AI, NanoGPT, Chutes, Electron Hub, Groq, Mistral AI, Moonshot, SiliconFlow, Fireworks, Cohere, Perplexity และอื่น ๆ
- **เลือกวิธีสลับได้ 2 แบบ** — สุ่ม (Random) เพื่อกระจายโหลดหลายบัญชี หรือ วนตามลำดับ (Round-robin)
- **ปรับจำนวนครั้งลองส่งใหม่อัตโนมัติได้** — 0 (สลับอย่างเดียว) ถึง 5 ครั้งต่อคำขอ
- **ตั้งค่าประเภท error และเวลาพักคีย์ได้** — `401/403`, `429`, `402`, `PROHIBITED_CONTENT`, และ `5xx/529`
- **จัดการคีย์ในหน้าเดียว เหมาะกับมือถือ** — เพิ่มทีละหลายคีย์ (`คีย์` หรือ `ชื่อ | คีย์`), ค้นหา, สลับคีย์ทันที, ยกเลิกพัก, แก้ไขชื่อในบรรทัด, ลบแบบยืนยันในหน้าเดียว (ไม่ใช้ `confirm`/`prompt` ที่เพี้ยนบน iOS WebView)
- **ตรวจสอบคำขอล่าสุด & ทดสอบคีย์** — เก็บเฉพาะ 5 ปัญหาล่าสุด ตัด API key, พรอมพ์, ข้อความแชท และโทเคนออกทั้งหมด พร้อมปุ่มคัดลอกรายงาน
- **คำสั่ง Slash**
  - `/keyrelay` — ดูคีย์ที่กำลังใช้อยู่
  - `/keyrelay rotate` — สลับไปคีย์สำรองถัดไปทันที
  - `/kr-debug` — เปิดหน้าต่างข้อมูลระบบสำหรับส่งตรวจปัญหา

## วิธีติดตั้ง

1. เปิด **Extensions → Install extension** ใน TauriTavern หรือ SillyTavern
2. วางลิงก์:
   ```
   https://github.com/inathael-58/SillyTavern-KeyRelay
   ```
3. รีโหลดหน้า แล้วตั้งค่าที่ **Extensions → Key Relay**

> หากเคยติดตั้งส่วนเสริมสลับคีย์ตัวอื่น (เช่น `TMRW—KeyFlow` หรือ `ZerxzLib`) ให้ปิดหรือลบออกก่อนเพื่อป้องกันการสลับคีย์ชนกัน การลบส่วนเสริมไม่ทำให้คีย์ใน Secret Manager หาย

## ความปลอดภัย

Key Relay ส่งคีย์จริงไปยัง `/api/secrets/*` (Secret Manager ของ TauriTavern / SillyTavern) โดยตรง ไม่บันทึกคีย์จริงลงใน extension settings หรือรายงานตรวจสอบ
