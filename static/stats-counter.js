"use strict";
(() => {
  // Keep the original server-rendered value, including suffixes and punctuation.
  if (!('IntersectionObserver' in window) ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const parse = text => {
    const m = text.match(/^([\s$€£₺]*)(\d{1,15}(?:[.,]\d{1,3})?)([\s+%kKmMbB]*?)$/);
    if (!m) return null;
    // Ambiguous separators (e.g. 1,234) stay static rather than misrepresenting a number.
    const separator = m[2].match(/[.,]/)?.[0];
    const decimals = separator ? m[2].split(separator)[1].length : 0;
    if (decimals === 3) return null;
    const target = Number(m[2].replace(',', '.'));
    if (!Number.isFinite(target) || target <= 0) return null;
    return {target, format: n => m[1] + n.toFixed(decimals).replace('.', separator || '.') + m[3]};
  };
  function animate(grid) {
    const values = Array.from(grid.querySelectorAll('dd .custom-stat-number, dd:not(:has(.custom-stat-number))')).flatMap(node => {
      const original = node.textContent;
      const parsed = parse(original);
      if (!parsed) return [];
      // Assistive technology receives the final value, not every animation frame.
      const visual = document.createElement('span');
      visual.setAttribute('aria-hidden', 'true');
      visual.textContent = original;
      node.setAttribute('aria-label', original);
      node.replaceChildren(visual);
      return [{visual, original, ...parsed}];
    });
    if (!values.length) return;
    const start = performance.now();
    function frame(now) {
      const t = Math.min(1, Math.max(0, (now - start) / 1200));
      const progress = 1 - Math.pow(1 - t, 3);
      values.forEach(v => {
        v.visual.textContent = t === 1 ? v.original : v.format(v.target * progress);
      });
      if (t < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      animate(entry.target);
    }
  }, {threshold: 0.1});
  document.querySelectorAll('.custom-stats-grid[data-count-up="yes"]').forEach(grid => observer.observe(grid));
})();
