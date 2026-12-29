# 2.2.0
- حجز طلب السحب قبل التحويل (`withdrawals/{id}/claim`، حقل إضافي بلا ترحيل) وتسجيله في Audit.
- فك الحجز: لصاحبه، أو للمالك مع سبب.
- رفع رقم الإصدار، وتحديث الاختبارات.

# 2.2.1
- منع support (وأي دور غير مالي) من قراءة deposits/withdrawals في القواعد؛ ملف المستخدم للدعم يأتي من `/support-user-summary` بلا مبالغ أو رصيد أو إيصالات أو بيانات تحويل أو تواصل.
- وقت رسائل الدردشة وإنشاء الإعلان من الخادم؛ تضييق رابط الصور.

# 2.2.2 — المرحلة أ
- قراءة `users` وحقولها الفرعية: صاحبها والأدوار المالية فقط؛ أزيلت القراءة العامة منها (المصدر العام `public_profiles`).
- `deals` و`disputes` وقوائم الانتظار المالية و`promo_codes`: الأدوار المالية (والأطراف للصفقات والنزاعات). `audit_logs`: المالك و`super_admin` فقط (لم يعد المحاسب يقرؤه).
- `/staff-read` للدعم بحقول مسموحة فقط؛ لا مبالغ في رسائل النظام الجديدة؛ لم يعد بريد المستخدم يُكتب في التذاكر الجديدة.

# 2.2.3
- إزالة عرض بريد المستخدم من رأس تذكرة الدعم (فات في 2.2.2).

## v2.2.6 — PWA, usage metrics, and profile deep links
- Added install affordance in Settings with browser prompt support and iOS/manual instructions.
- Added authenticated, rate-limited usage reporting with bounded session duration and idempotent event IDs.
- Added owner-only aggregate usage summary endpoint and owner dashboard display.
- Added GitHub Pages `404.html` fallback for `/u/{uid}` public profile links and profile URL copy action.
- Updated privacy notice for aggregate usage telemetry and sensitive-file handling distinctions.

## v2.2.6 — chat link and markup hardening
- Bumped static asset and Service Worker cache version to 2.2.6 to avoid stale client assets.
- Added client-side rejection of external URLs, executable URL schemes, and active HTML markup in user chat text.
- Added matching Firebase Realtime Database message validation as a second enforcement layer, while preserving reserved internal protocol messages.
- Added Worker-side rejection for the administrator/support chat-send API.
- Added `tests/chat-link-policy.mjs` contract checks.
- No financial operation logic was intentionally changed.
