# الاختبارات (محلية بمحاكي)
- tests/withdraw-claim.mjs: نجح — 11/11 passed 
- tests/money.mjs: نجح — 4948/4948 سليمة 
- tests/money-cases.mjs: نجح — 42/42 passed 
- tests/money-limit.mjs: نجح — التراكم فُرّغ خلال 20 دقيقة، أعلى استدعاء 47 22/22 passed 
- tests/admin-auth.mjs: نجح — 14/14 passed 
- tests/admin-browser.mjs: نجح — 15/15 passed 
- tests/file-access.mjs: نجح — 84/84 passed 
- tests/real.mjs: فشل — TypeError: Failed to parse URL from undefined/is_test_database.json?auth=undefined   [cause]: TypeError: Invalid URL 

## لم تُنفذ
Firebase تجريبي، قياس CPU، اختبارات الحمل.

## 2.2.1
- rules-and-support: مقيّم محلي لتعابير القواعد، وليس محاكي Firebase.
- rules-and-support: نجح 45/45
- withdraw-claim: نجح 11/11
- money: نجح 4948/4948
- money-cases: نجح 42/42
- money-limit: نجح 22/22
- admin-auth: نجح 14/14
- admin-browser: نجح 15/15
- file-access: نجح 84/84

## 2.2.2 (محلي)
- rules-and-support: نجح 95/95
- withdraw-claim: نجح 11/11
- money: نجح 4948/4948
- money-cases: نجح 42/42
- money-limit: نجح 22/22
- admin-auth: نجح 14/14
- admin-browser: نجح 15/15
- file-access: نجح 84/84
- rules-emulator: **لم يُشغَّل** (لا يتوفر المحاكي في بيئة الإعداد)
