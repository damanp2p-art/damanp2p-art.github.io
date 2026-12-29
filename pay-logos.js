/* DAMAN P2P • شعارات طرق الدفع — صور محلية */
window.payLogo = function (id, size) {
  size = Number(size) || 32;
  var names = { bankak: "بنكك", fawry: "فوري", mycashi: "ماي كاشي" };
  if (names[id]) return '<img class="pay-logo" src="logos/' + id + '.jpg" width="' + size + '" height="' + size + '" alt="' + names[id] + '" style="border-radius:9px;flex-shrink:0;object-fit:cover">';
  return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg" role="img"><rect width="40" height="40" rx="9" fill="#64748b"/><text x="20" y="27" text-anchor="middle" font-family="Arial,sans-serif" font-weight="900" font-size="18" fill="#fff">؟</text></svg>';
};
