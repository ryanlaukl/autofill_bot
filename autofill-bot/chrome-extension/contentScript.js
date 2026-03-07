// Content script: listens for a 'fill' message and fills fields according to the provided config
(function () {
  function waitForSelector(selectorOrArray, timeout = 5000) {
    // accepts string selector or array of candidate selectors
    const candidates = Array.isArray(selectorOrArray) ? selectorOrArray : [selectorOrArray];
    return new Promise((resolve, reject) => {
      function find() {
        for (const sel of candidates) {
          try {
            if (!sel) continue;
            const el = document.querySelector(sel);
            if (el) return el;
          } catch (e) {
            // ignore invalid selectors
          }
        }
        return null;
      }

      const foundNow = find();
      if (foundNow) return resolve(foundNow);

      const observer = new MutationObserver(() => {
        const f = find();
        if (f) {
          observer.disconnect();
          resolve(f);
        }
      });
      observer.observe(document.documentElement || document.body, { childList: true, subtree: true });
      setTimeout(() => {
        observer.disconnect();
        reject(new Error('timeout waiting for ' + JSON.stringify(candidates)));
      }, timeout);
    });
  }

  function guessSelectorsForLogicalName(name) {
    // basic heuristics for common JR-West form fields
    const s = name && name.toLowerCase();
    if (!s) return [];
    if (s.includes('origin') || s.includes('depart') || s.includes('from')) {
      return [
        'input[name="inputDepartStName"]',
        'input[name*="depart"]',
        'input[placeholder*="出発"]',
        'input[aria-label*="出発"]',
        'input[type="search"]'
      ];
    }
    if (s.includes('destination') || s.includes('arrive') || s.includes('to')) {
      return [
        'input[name="inputArriveStName"]',
        'input[name*="arrive"]',
        'input[placeholder*="到着"]',
        'input[aria-label*="到着"]',
        'input[type="search"]'
      ];
    }
    if (s.includes('date')) {
      return [
        'input[name="inputDate"]',
        'input[type="date"]',
        'input[placeholder*="日"]',
        'input[aria-label*="日"]'
      ];
    }
    if (s.includes('time') || s.includes('hour') || s.includes('minute')) {
      return [
        'input[name="inputTime"]',
        'select[name="inputHour"]',
        'select[name="inputMinute"]',
        'input[type="time"]'
      ];
    }
    if (s.includes('option') || s.includes('seto') || s.includes('sunrise')) {
      return [
        '#opt-seto-solo',
        '#opt-seto-single',
        '#opt-seto-twin',
        'input[type="radio"][value*="seto"]',
        'label:contains("Sunrise Seto")'
      ];
    }
    return [];
  }

  async function performAction(field) {
    const { action, selector, value, name } = field;
    // Actions that do NOT require a selector should be handled early
    if (action === 'waitForNavigation') {
      const start = location.href;
      const timeoutMs = field.timeout || 10000;
      const startTs = Date.now();
      while (Date.now() - startTs < timeoutMs) {
        if (location.href !== start) return { ok: true, from: start, to: location.href };
        await new Promise((r) => setTimeout(r, 200));
      }
      return { ok: false, reason: 'nav-timeout', from: start, to: location.href };
    }

    if (action === 'waitForUrlIncludes') {
      const want = String(value || field.value || '');
      const timeoutMs = field.timeout || 10000;
      const startTs = Date.now();
      while (Date.now() - startTs < timeoutMs) {
        if (location.href.indexOf(want) !== -1) return { ok: true, url: location.href };
        await new Promise((r) => setTimeout(r, 200));
      }
      return { ok: false, reason: 'url-timeout', url: location.href };
    }

    // From here on we expect an element selector for DOM actions
    let selCandidate = selector;
    if (!selCandidate && name) {
      selCandidate = guessSelectorsForLogicalName(name);
    }
    if (!selCandidate) {
      console.warn('performAction missing selector/name for field', JSON.stringify(field, null, 2));
      return { ok: false, reason: 'selector-missing', field };
    }

    try {
      const el = await waitForSelector(selCandidate, 7000).catch(() => null);
      // If the configured selector is a string that matches multiple OPTIONs, prefer an
      // OPTION whose visible text exactly equals the requested value (normalized).
      if (action === 'select' && typeof field.selector === 'string' && field.value) {
        try {
          const nodes = Array.from(document.querySelectorAll(field.selector));
          if (nodes.length > 1) {
            const wantRaw = String(field.value || '');
            const wantNormRaw = wantRaw.normalize ? wantRaw.normalize('NFKC') : wantRaw;
            const wantNormTrim = wantNormRaw.toLowerCase().replace(/\s+/g, ' ').trim();
            let chosen = null;
            for (const n of nodes) {
              const txt = (n.textContent || '').trim();
              const txtNormRaw = txt.normalize ? txt.normalize('NFKC') : txt;
              const txtNormTrim = txtNormRaw.toLowerCase().replace(/\s+/g, ' ').trim();
              if (txtNormTrim === wantNormTrim) { chosen = n; break; }
            }
            if (chosen) {
              // If we found an OPTION, select its parent SELECT
              if (chosen.tagName === 'OPTION' && chosen.parentElement && chosen.parentElement.tagName === 'SELECT') {
                const parent = chosen.parentElement;
                const wasDisabledP = parent.disabled;
                if (wasDisabledP) parent.disabled = false;
                chosen.selected = true;
                parent.value = chosen.value;
                parent.dispatchEvent(new Event('change', { bubbles: true }));
                if (wasDisabledP) parent.disabled = true;
                return { ok: true, debug: { tag: 'OPTION', text: chosen.textContent, value: chosen.value } };
              }
              // If the chosen node is a SELECT, set its value if possible
              if (chosen.tagName === 'SELECT') {
                const wasDisabled = chosen.disabled;
                if (wasDisabled) chosen.disabled = false;
                const opt = Array.from(chosen.options).find(o => (o.textContent||'').normalize ? (o.textContent||'').normalize('NFKC').toLowerCase().trim() === wantNormTrim : (o.textContent||'').toLowerCase().trim() === wantNormTrim);
                if (opt) {
                  chosen.value = opt.value;
                  chosen.dispatchEvent(new Event('change', { bubbles: true }));
                  if (wasDisabled) chosen.disabled = true;
                  return { ok: true, debug: { tag: 'SELECT', selectedText: opt.textContent, selected: opt.value } };
                }
              }
            }
          }
        } catch (e) {
          console.warn('multi-match selection helper failed', e);
        }
      }
      if (!el) {
        console.warn('Selector not found:', selCandidate);
        return { ok: false, reason: 'not-found', selector: selCandidate };
      }

      const debugInfo = { tag: el.tagName, id: el.id || null, class: el.className || null };

      if (action === 'fill') {
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable) {
          el.focus();
          el.value = value || '';
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true };
        }
        // fallback: set innerText
        el.textContent = value || '';
        return { ok: true };
      }

      if (action === 'select' || action === 'select_by_value') {
        if (el.tagName === 'SELECT') {
          const wasDisabled = el.disabled;
          if (wasDisabled) el.disabled = false;
          // gather option list for debugging
          const optionsList = Array.from(el.options).map(o => ({ text: (o.textContent||'').trim(), value: o.value, dataRoute: o.getAttribute && o.getAttribute('data-route') }));
          // try set by value
          const option = Array.from(el.options).find(o => o.value === String(value));
          if (option) {
            el.value = option.value;
            el.dispatchEvent(new Event('change', { bubbles: true }));
            if (wasDisabled) el.disabled = true;
            return { ok: true, debug: Object.assign(debugInfo, { options: optionsList }), selected: option.value, reason: 'matched-by-value' };
          }
          // fallback: set value directly
          el.value = value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
          if (wasDisabled) el.disabled = true;
          return { ok: true, debug: Object.assign(debugInfo, { options: optionsList }), selected: el.value, reason: 'set-value-fallback' };
        }
        // if the selector matched an OPTION element, select it on the parent SELECT
        if (el.tagName === 'OPTION') {
          try {
            const parent = el.parentElement;
            if (parent && parent.tagName === 'SELECT') {
              const wasDisabledP = parent.disabled;
              if (wasDisabledP) parent.disabled = false;
              el.selected = true;
              parent.value = el.value;
              parent.dispatchEvent(new Event('change', { bubbles: true }));
              if (wasDisabledP) parent.disabled = true;
              return { ok: true, debug: debugInfo, selected: el.value };
            }
          } catch (e) {}
        }
        // try to set attribute on non-select
        try { el.setAttribute('value', value); } catch (e) {}
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return { ok: true, debug: debugInfo };
      }

      if (action === 'select_by_text') {
        if (el.tagName === 'SELECT') {
          const wasDisabled = el.disabled;
          if (wasDisabled) el.disabled = false;
          // Normalize and token-match to handle fullwidth chars and parentheses
          const wantRaw = String(value || field.value || '');
          const wantNormRaw = wantRaw.normalize ? wantRaw.normalize('NFKC') : wantRaw;
          const wantNorm = wantNormRaw.toLowerCase();
          const wantNormTrim = wantNorm.replace(/\s+/g, ' ').trim();
          const wantTokens = (wantNormTrim.match(/\w+/g) || [wantNormTrim]).filter(Boolean);
          let foundOpt = null;
          console.debug('select_by_text: want', { wantRaw, wantNormTrim, wantTokens });
          const comparisons = [];
          const normalizeForAlnum = s => (s || '').replace(/[^0-9a-zA-Z\u3000-\u303F\u3040-\u30FF\u4E00-\u9FFF]+/g, '').toLowerCase();
          const stripParens = s => (s || '').replace(/\([^)]*\)/g, '').replace(/（[^）]*）/g, '').replace(/[~～]/g, ' ').trim();
          const wantAlnum = normalizeForAlnum(wantNormTrim);
          const wantNoParen = stripParens(wantNormTrim);
          let idx = 0;
          for (const o of Array.from(el.options)) {
            const txt = (o.textContent || '').trim();
            const txtNormRaw = txt.normalize ? txt.normalize('NFKC') : txt;
            const txtNorm = txtNormRaw.toLowerCase();
            const txtNormTrim = txtNorm.replace(/\s+/g, ' ').trim();
            const exactMatch = txtNormTrim === wantNormTrim;
            const valueMatch = !!(o.value && String(o.value) === wantRaw);
            const allTokensMatch = wantTokens.length > 0 ? wantTokens.every(tok => txtNormTrim.indexOf(tok) !== -1) : false;
            const txtAlnum = normalizeForAlnum(txtNormTrim);
            const alnumMatch = txtAlnum && wantAlnum && txtAlnum === wantAlnum;
            const txtNoParen = stripParens(txtNormTrim);
            const noParenMatch = txtNoParen === wantNoParen;
            const substringMatch = txtNormTrim.indexOf(wantNormTrim) !== -1 || wantNormTrim.indexOf(txtNormTrim) !== -1;
            const dataRouteAttr = o.getAttribute && (o.getAttribute('data-route') || (o.dataset && o.dataset.route));
            const dataRouteMatch = !!(dataRouteAttr && ((field && field.dataRoute && String(field.dataRoute) === dataRouteAttr) || String(wantRaw) === dataRouteAttr));
            const cmp = { idx, optionValue: o.value, optionText: txt, txtNormTrim, exactMatch, valueMatch, allTokensMatch, alnumMatch, noParenMatch, substringMatch, dataRoute: dataRouteAttr, dataRouteMatch };
            comparisons.push(cmp);
            console.debug('select_by_text: compare', cmp);
            if (dataRouteMatch) { foundOpt = o; console.debug('select_by_text: matched data-route', cmp); break; }
            if (exactMatch) { foundOpt = o; console.debug('select_by_text: matched exact', cmp); break; }
            if (noParenMatch) { foundOpt = o; console.debug('select_by_text: matched no-paren', cmp); break; }
            if (alnumMatch) { foundOpt = o; console.debug('select_by_text: matched alnum', cmp); break; }
            if (valueMatch) { foundOpt = o; console.debug('select_by_text: matched value', cmp); break; }
            if (allTokensMatch) { foundOpt = o; console.debug('select_by_text: matched tokens', cmp); break; }
            if (substringMatch) { foundOpt = o; console.debug('select_by_text: matched substring', cmp); break; }
            idx++;
          }

          // If nothing matched by strict heuristics, try fuzzy (Levenshtein) fallback
          if (!foundOpt) {
            function levenshtein(a, b) {
              const al = a.length, bl = b.length;
              if (al === 0) return bl;
              if (bl === 0) return al;
              const v0 = new Array(bl + 1).fill(0).map((_,i) => i);
              const v1 = new Array(bl + 1).fill(0);
              for (let i = 0; i < al; i++) {
                v1[0] = i + 1;
                for (let j = 0; j < bl; j++) {
                  const cost = a[i] === b[j] ? 0 : 1;
                  v1[j+1] = Math.min(v1[j] + 1, v0[j+1] + 1, v0[j] + cost);
                }
                for (let k = 0; k <= bl; k++) v0[k] = v1[k];
              }
              return v1[bl];
            }

            const wantKey = wantAlnum || wantNormTrim;
            let best = null;
            for (const c of comparisons) {
              const txtKey = normalizeForAlnum(c.txtNormTrim) || c.txtNormTrim;
              const dist = levenshtein(wantKey, txtKey);
              const normDist = dist / Math.max(1, Math.max(wantKey.length, txtKey.length));
              c.levenshtein = dist;
              c.normLevenshtein = normDist;
              if (!best || normDist < best.normLevenshtein) best = { cmp: c, normLevenshtein: normDist };
            }
            console.debug('select_by_text: fuzzy best', best);
            // choose fuzzy match only if relatively close (<= 0.30)
            if (best && best.normLevenshtein <= 0.30) {
              const o = el.options[best.cmp.idx];
              foundOpt = o;
              console.debug('select_by_text: matched fuzzy', { idx: best.cmp.idx, optionValue: o.value, optionText: o.textContent, normLevenshtein: best.normLevenshtein });
            }
          }

          if (foundOpt) {
            try {
              // If we matched an OPTION node, select it specifically to avoid ambiguity
              if (foundOpt.tagName === 'OPTION' && foundOpt.parentElement && foundOpt.parentElement.tagName === 'SELECT') {
                const parent = foundOpt.parentElement;
                const idx = Array.prototype.indexOf.call(parent.options, foundOpt);
                // mark selected explicitly so duplicate values don't select the wrong option
                foundOpt.selected = true;
                if (typeof idx === 'number' && idx >= 0) parent.selectedIndex = idx;
                parent.dispatchEvent(new Event('change', { bubbles: true }));
              } else {
                el.value = foundOpt.value;
                el.dispatchEvent(new Event('change', { bubbles: true }));
              }
            } catch (e) {
              try { el.value = foundOpt.value; el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e2) {}
            }
            if (wasDisabled) el.disabled = true;
            const optionsList = Array.from(el.options).map(o => ({ text: (o.textContent||'').trim(), value: o.value, dataRoute: o.getAttribute && o.getAttribute('data-route') }));
            return { ok: true, debug: Object.assign(debugInfo, { options: optionsList, comparisons }), selectedText: foundOpt.textContent, selected: foundOpt.value, reason: 'matched-by-text' };
          }
          if (wasDisabled) el.disabled = true;
          const optionsList = Array.from(el.options).map(o => ({ text: (o.textContent||'').trim(), value: o.value, dataRoute: o.getAttribute && o.getAttribute('data-route') }));
          return { ok: false, reason: 'option-not-found', debug: Object.assign(debugInfo, { options: optionsList, comparisons }), want: wantRaw };
        }
        return { ok: false, reason: 'not-a-select', debug: debugInfo };
      }

      if (action === 'click') {
        // enable if disabled (e.g., submit button)
        try {
          if (el.disabled) el.disabled = false;
        } catch (e) {}
        try { el.click(); } catch (e) { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
        return { ok: true, debug: debugInfo };
      }

      // wait for page navigation (href change)
      if (action === 'waitForNavigation') {
        const start = location.href;
        const timeoutMs = field.timeout || 10000;
        const startTs = Date.now();
        while (Date.now() - startTs < timeoutMs) {
          if (location.href !== start) return { ok: true, from: start, to: location.href };
          await new Promise((r) => setTimeout(r, 200));
        }
        return { ok: false, reason: 'nav-timeout', from: start, to: location.href };
      }

      // wait until URL includes a substring
      if (action === 'waitForUrlIncludes') {
        const want = String(value || field.value || '');
        const timeoutMs = field.timeout || 10000;
        const startTs = Date.now();
        while (Date.now() - startTs < timeoutMs) {
          if (location.href.indexOf(want) !== -1) return { ok: true, url: location.href };
          await new Promise((r) => setTimeout(r, 200));
        }
        return { ok: false, reason: 'url-timeout', url: location.href };
      }

      // wait for an element matching selector/value
      if (action === 'waitForSelector') {
        const sel = field.selector || field.value || value;
        try {
          const found = await waitForSelector(sel, field.timeout || 10000).catch(() => null);
          if (found) return { ok: true, selector: sel };
          return { ok: false, reason: 'selector-timeout', selector: sel };
        } catch (e) {
          return { ok: false, reason: e && e.message };
        }
      }

      return { ok: false, reason: 'unknown-action' };
    } catch (err) {
      console.error('performAction error', err, field);
      return { ok: false, reason: err.message };
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.action !== 'fill') return;
    (async () => {
      const results = [];
      for (const fld of msg.fields || []) {
        const res = await performAction(fld);
        results.push({ field: fld, result: res });
        // small delay between actions to allow UI updates
        await new Promise((r) => setTimeout(r, 250));
      }
      // Optionally submit if configuration included a submit action
      sendResponse({ ok: true, caseId: msg.caseId, results });
    })();
    // indicates we'll send response asynchronously
    return true;
  });
})();
