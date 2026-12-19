// Runs before the first paint: a refresh starts in the colour you left, instead of the default one.
try { const t = JSON.parse(localStorage.getItem('afterglow.tone')); if (Number.isFinite(t.h) && Number.isFinite(t.k)) { const s = document.documentElement.style; s.setProperty('--h', t.h); s.setProperty('--k', t.k); } } catch { /* first visit */ }
