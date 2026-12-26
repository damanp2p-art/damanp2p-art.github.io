/* DAMAN P2P • Inline SVG logos — no external requests */
window.payLogo = function (id, size) {
  size = size || 32;
  var svgs = {
    bankak: '<svg width="' + size + '" height="' + size + '" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="بنكك"><rect width="40" height="40" rx="9" fill="#1e3a8a"/><text x="20" y="27" text-anchor="middle" font-family="Arial,sans-serif" font-weight="900" font-size="18" fill="#fff">B</text></svg>',
    fawry: '<svg width="' + size + '" height="' + size + '" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="فوري"><rect width="40" height="40" rx="9" fill="#e11d48"/><text x="20" y="27" text-anchor="middle" font-family="Arial,sans-serif" font-weight="900" font-size="18" fill="#fff">F</text></svg>',
    mycashi: '<svg width="' + size + '" height="' + size + '" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="ماي كاشي"><rect width="40" height="40" rx="9" fill="#ea580c"/><text x="20" y="27" text-anchor="middle" font-family="Arial,sans-serif" font-weight="900" font-size="18" fill="#fff">M</text></svg>'
  };
  return svgs[id] || '<svg width="' + size + '" height="' + size + '" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg" role="img"><rect width="40" height="40" rx="9" fill="#64748b"/><text x="20" y="27" text-anchor="middle" font-family="Arial,sans-serif" font-weight="900" font-size="18" fill="#fff">?</text></svg>';
};
