<!DOCTYPE html>
<html lang="ar" dir="rtl" class="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>ضمان DAMAN P2P — سوق الحسابات الآمن</title>
<meta name="description" content="منصة وساطة آمنة لبيع وشراء حسابات الألعاب في السودان.">
<meta name="theme-color" content="#0a0a0a">

<link rel="manifest" href="manifest.json">
<link rel="icon" type="image/png" href="icon-192.png">
<link rel="apple-touch-icon" href="icon-192.png">

<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;500;600;700;800;900&display=swap">
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css" crossorigin="anonymous" referrerpolicy="no-referrer">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/sweetalert2@11.10.5/dist/sweetalert2.min.css">
<link rel="stylesheet" href="style.css">

<script src="theme-init.js"></script>
</head>
<body>

<header id="header">
  <div class="header-inner">
    <button type="button" class="brand" id="brand-link" aria-label="ضمان DAMAN">
      <div class="brand-mark" aria-hidden="true"><i class="fa-solid fa-shield-halved"></i></div>
      <div class="brand-text">
        <div class="brand-title">ضمان DAMAN P2P</div>
        <div class="brand-sub">سوق آمن ومضمون • السودان</div>
      </div>
    </button>
    <div class="header-actions">
      <div class="balance-chip" id="balance-chip" style="display:none" aria-live="polite">
        <i class="fa-solid fa-wallet" aria-hidden="true"></i>
        <span id="balance-text">0 ج</span>
      </div>
      <button type="button" class="icon-btn" id="btn-theme" aria-label="تبديل الوضع" title="تبديل الوضع">
        <i class="fa-solid fa-gear" id="icon-theme" aria-hidden="true"></i>
      </button>
      <button type="button" class="btn-signup hidden" id="btn-signup" data-action="google-signin">
        <i class="fa-solid fa-user-plus" aria-hidden="true"></i> إنشاء حساب
      </button>
      <button type="button" class="icon-btn" id="btn-notifications" aria-label="الإشعارات" title="الإشعارات">
        <i class="fa-solid fa-bell" aria-hidden="true"></i>
        <span class="badge-dot hidden" id="notif-badge">0</span>
      </button>
      <a href="kyc.html" class="icon-btn" id="btn-support" aria-label="الدعم والتوثيق" title="الدعم والتوثيق">
        <i class="fa-solid fa-headset" aria-hidden="true"></i>
      </a>
    </div>
  </div>
</header>

<div class="white-strip" aria-hidden="true">DAMAN P2P</div>

<div class="ticker hidden" id="ticker" aria-hidden="true">
  <div class="ticker-inner" id="ticker-inner"></div>
</div>

<main id="app" aria-live="polite">
  <div class="spinner" role="status" aria-label="جارٍ التحميل"></div>
</main>

<footer id="footer">
  <a href="terms.html">الشروط والأحكام</a>
  <span class="sep">|</span>
  <a href="privacy.html">سياسة الخصوصية</a>
  <span class="sep">|</span>
  <a href="aml.html">مكافحة غسل الأموال</a>
  <br>
  <a href="refunds.html">النزاعات والاسترداد</a>
  <span class="sep">|</span>
  <a href="acceptable-use.html">الاستخدام المقبول</a>
  <span class="version">DAMAN P2P • الإصدار 1.6.4 • السودان</span>
</footer>

<nav id="nav" aria-label="التنقل الرئيسي">
  <div class="nav-inner">
    <button type="button" class="nav-item" data-tab="feed" aria-current="page">
      <i class="fa-solid fa-store" aria-hidden="true"></i><span>السوق</span>
    </button>
    <button type="button" class="nav-item" data-tab="add">
      <i class="fa-solid fa-circle-plus" aria-hidden="true"></i><span>إعلان</span>
    </button>
    <button type="button" class="nav-item" data-tab="chats">
      <i class="fa-solid fa-comment" aria-hidden="true"></i><span>الدردشة</span>
      <span class="nav-badge hidden" id="chats-badge">0</span>
    </button>
    <button type="button" class="nav-item" data-tab="wallet">
      <i class="fa-solid fa-wallet" aria-hidden="true"></i><span>المحفظة</span>
    </button>
    <button type="button" class="nav-item" data-tab="me">
      <i class="fa-solid fa-user" aria-hidden="true"></i><span>حسابي</span>
    </button>
  </div>
</nav>

<script src="https://cdn.jsdelivr.net/npm/sweetalert2@11.10.5/dist/sweetalert2.all.min.js"></script>
<script src="pay-logos.js"></script>
<script type="module" src="script.js"></script>

</body>
</html>
