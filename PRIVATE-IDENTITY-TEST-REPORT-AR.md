# تقرير اختبار مسار هوية التشفير

- `node --check worker.js`: ناجح.
- `node --check private-crypto.js`: ناجح.
- `node tests/private-identity.mjs`: 6 assertions passed.
- `node tests/private-crypto.mjs`: 11 assertions passed.
- `node tests/file-access.mjs`: 36/36 passed بعد تطبيق سياسة المالك وصاحب الملف فقط.
- `node tests/admin-auth.mjs`: 14/14 passed.
- `node tests/rules-and-support.mjs`: 95/95 passed.
- `node tests/withdraw-claim.mjs`: 11/11 passed.

هذه اختبارات محلية فقط. لم يتم الاتصال بـ Firebase حقيقي، ولم يتم تشغيل Firebase Emulator أو اختبار حمل أو نشر Worker. اختبار الهوية لا يحاكي التنافس المتزامن في RTDB؛ يعتمد منع الاستبدال في الإنتاج على دعم ETag/If-Match من Firebase RTDB.

لم يتغير منطق المعاملات المالية. لم يتم دمج تشفير الملفات في `/upload` و`/file` بعد، ولذلك لا تزال الملفات الخاصة القديمة والجديدة على المسار الحالي غير مشفرة طرفياً.
