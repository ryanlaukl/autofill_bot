(function(){
  // Utility helpers for content script — separated for clarity.
  function waitForSelector(selectorOrArray, timeout = 5000) {
    const candidates = Array.isArray(selectorOrArray) ? selectorOrArray : [selectorOrArray];
    return new Promise((resolve, reject) => {
      function find() {
        for (const sel of candidates) {
          try { if (!sel) continue; const el = document.querySelector(sel); if (el) return el; } catch (e) {}
        }
        return null;
      }

      const foundNow = find();
      if (foundNow) return resolve(foundNow);

      const observer = new MutationObserver(() => {
        const f = find();
        if (f) { observer.disconnect(); resolve(f); }
      });
      observer.observe(document.documentElement || document.body, { childList: true, subtree: true });
      setTimeout(() => { observer.disconnect(); reject(new Error('timeout waiting for ' + JSON.stringify(candidates))); }, timeout);
    });
  }

  function ensureClick(el) {
    try { el.click(); return true; } catch (e) {}
    try { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return true; } catch (e) {}
    try { el.focus && el.focus(); el.dispatchEvent && el.dispatchEvent(new Event('click', { bubbles: true })); return true; } catch (e) {}
    return false;
  }

  function tryFindRadioAlternative(name, value) {
    try {
      if (name) {
        const inputs = Array.from(document.querySelectorAll('input[name="' + name + '"]'));
        if (inputs && inputs.length) {
          if (value) {
            const candidates = inputs.filter(i => (i.value || '').toString() === value.toString());
            if (candidates.length) return candidates[0];
            const prefix = value.toString().slice(0, Math.max(1, value.toString().length - 1));
            const starts = inputs.find(i => (i.value || '').toString().startsWith(prefix));
            if (starts) return starts;
            const contains = inputs.find(i => (i.value || '').toString().indexOf(value.toString()) !== -1);
            if (contains) return contains;
          }
          const any = inputs[0];
          if (any) return any;
        }
      }
      const img = document.querySelector('label.toggle-check-button-2 img[alt="有空位"]');
      if (img) return img.closest('label') || img;
    } catch (e) {}
    return null;
  }

  function hookUrlChange() {
    if (window.__autofill_url_hooked) return;
    window.__autofill_url_hooked = true;
    window.__autofill_last_url = location.href;
    function dispatchUrlChange() {
      try { const ev = new CustomEvent('autofill-url-change', { detail: { url: location.href } }); window.dispatchEvent(ev); window.__autofill_last_url = location.href; } catch (e) {}
    }
    const _push = history.pushState;
    const _replace = history.replaceState;
    history.pushState = function () { const r = _push.apply(this, arguments); dispatchUrlChange(); return r; };
    history.replaceState = function () { const r = _replace.apply(this, arguments); dispatchUrlChange(); return r; };
    window.addEventListener('popstate', dispatchUrlChange);
    window.addEventListener('hashchange', dispatchUrlChange);
  }

  // export to global namespace for other content script modules
  try {
    window.AutofillBot = window.AutofillBot || {};
    window.AutofillBot.utils = window.AutofillBot.utils || {};
    window.AutofillBot.utils.waitForSelector = waitForSelector;
    window.AutofillBot.utils.ensureClick = ensureClick;
    window.AutofillBot.utils.tryFindRadioAlternative = tryFindRadioAlternative;
    window.AutofillBot.utils.hookUrlChange = hookUrlChange;
  } catch (e) {}
})();
