# Payroll

## Development

Backend:

```bash
cd backend
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload
```

Frontend:

```bash
cd frontend
npm install
npm run dev
```

Environment files are intentionally excluded from Git. Copy the required
PostgreSQL connection values into `backend/.env` and set `VITE_API_URL` in
`frontend/.env` when the API is not running at `http://127.0.0.1:8000/api`.

## ก่อน Deploy

1. สร้าง `backend/.env` จาก `backend/.env.example` และกำหนดค่า secret ทุกตัวใหม่
   โดยเฉพาะ `JWT_SECRET` ห้ามนำค่าจากเครื่องพัฒนาไปใช้ซ้ำ
   กับระบบอื่น
2. ตั้ง `APP_ENV=production`, `ALLOWED_ORIGINS` และ `TRUSTED_HOSTS` ให้เป็น domain
   จริงเท่านั้น แล้วตรวจว่า `VITE_API_URL` ใช้ HTTPS ของ API จริง
3. สำรองฐานข้อมูลก่อน แล้วใช้ migration ใน `backend/migrations/` ตามลำดับกับ
   ฐานข้อมูลปลายทางเพียงครั้งเดียว โดยต้องรวม `011`, `012`, `013` สำหรับระบบ
   ฉบับแก้ไขรอบเงินเดือน
   ตั้งแต่ migration `029_payroll_reviewer.sql` backend จะตรวจและใช้ migration นี้
   ในธุรกรรมเดียวเมื่อเริ่มงาน หากยังไม่มีคอลัมน์สำหรับผู้ตรวจสอบ
4. ติดตั้ง backend ด้วย `pip install -r backend/requirements.txt`, build frontend
   ด้วย `npm --prefix frontend run build`, และตั้ง reverse proxy ตาม
   `deploy/nginx.conf.example`
5. ตรวจ `/healthz`, ล็อกอินหนึ่งบัญชีต่อ role, การเพิ่ม/แก้ไข/ปิดใช้งานพนักงาน,
   ส่งอนุมัติ, อนุมัติ, สร้างฉบับแก้ไข, ดู PDF และส่งอีเมล ก่อนเปิดให้ผู้ใช้จริง

## ผู้ตรวจสอบเงินเดือน

แอดมินกำหนดผู้ตรวจสอบได้หนึ่งบัญชีจากหน้าจัดการผู้ใช้งาน โดยเลือกพนักงานที่มีอยู่แล้ว
หรือกำหนดสิทธิ์ให้บัญชีเดิม ระบบไม่สร้างข้อมูลพนักงานซ้ำ บัญชีที่สร้างใหม่ต้องเปลี่ยน
รหัสผ่านชั่วคราวในการเข้าใช้ครั้งแรก ผู้ตรวจสอบเห็นทุกฝ่าย ส่งกลับแก้ไขหรือส่งต่อ
ผู้บริหารได้ แต่ไม่สามารถอนุมัติเงินเดือนหรือแก้ข้อมูลตาราง

บัญชีเดิมที่ได้รับสิทธิ์ผู้ตรวจสอบยังคงบทบาทเดิม และมีเมนู “ตรวจเงินเดือน” เพิ่มขึ้น
แอดมินยกเลิกสิทธิ์นี้ได้ บัญชีที่มีสิทธิ์อนุมัติเงินเดือนเป็นผู้ตรวจสอบไม่ได้
(คอลัมน์ `can_review_payroll` เพิ่มโดย migration `030_payroll_review_right.sql`
ซึ่ง backend ใช้ให้เองเมื่อเริ่มงานเช่นเดียวกับ `029`)
รอบที่ส่งใหม่มีลำดับ `แบบร่าง → รอผู้ตรวจสอบ → รอผู้บริหารอนุมัติ → อนุมัติแล้ว`
รายการที่ส่งก่อนมีขั้นผู้ตรวจสอบและยังไม่อนุมัติ จะถูกย้ายกลับไปรอผู้ตรวจสอบ (migration `031_requeue_unreviewed_batches.sql`)
