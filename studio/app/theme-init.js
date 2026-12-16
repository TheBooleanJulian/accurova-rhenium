// Apply the remembered theme before first paint (external file so the CSP can stay strict).
try {
  const t = localStorage.getItem('rhenium-theme');
  if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t;
} catch (e) {}
