// Content script: listens for a 'fill' message and fills fields according to the provided config
(function () {
  // Utilities and state are now split into separate files and injected before
  // this main content script. Bind to those helpers (fallback to no-op)
  const utils = (window.AutofillBot && window.AutofillBot.utils) || {};
  const state = (window.AutofillBot && window.AutofillBot.state) || {};
  const waitForSelector = utils.waitForSelector || (sel => Promise.reject(new Error('waitForSelector missing')));
  const ensureClick = utils.ensureClick || (el => { try { el.click(); return true; } catch (e) { return false; } });
  const tryFindRadioAlternative = utils.tryFindRadioAlternative || ( () => null );
  const hookUrlChange = utils.hookUrlChange || ( () => {} );
  const sendLog = state.sendLog || ( () => {} );
  const persistCompletedMaps = state.persistCompletedMaps || ( () => {} );
  try { hookUrlChange(); } catch (e) {}
  let __autofill_currentCaseId = null;
    let __autofill_currentGroupKey = null;
  async function performAction(field) {
    console.log('[AutofillBot] Running action:', field.action, field, 'groupKey=', __autofill_currentGroupKey, 'caseId=', __autofill_currentCaseId);
    const { action, selector, value, name } = field;

    // helper: normalize selector(s)
    function normSelLocal(s) {
      if (!s) return '';
      if (Array.isArray(s)) return s.slice().map(String).sort().join('||');
      return String(s);
    }

    // build per-action key to ensure each action runs once across navigations
    let actionKey = null;
    const isGroup = ((!action || action === 'group' || action === 'page') && Array.isArray(field.actions));
    // If the action (or group) declares a page title prefix, ensure the current document.title matches
    try {
      const titlePref = field.pageTitlePrefix || field.title || (field.when && field.when.pageTitlePrefix) || null;
      if (titlePref && typeof document !== 'undefined' && document.title && String(document.title).indexOf(String(titlePref)) !== 0) {
        console.log('[AutofillBot] skipping action due title mismatch:', titlePref, 'currentTitle=', document.title);
        try { sendLog({ level: 'warn', evt: 'title.mismatch', want: titlePref, title: document.title, field: field }); } catch (e) {}
        return { ok: false, reason: 'title-mismatch', want: titlePref, title: document.title };
      }
    } catch (e) {}
    if (!isGroup) {
      try {
        actionKey = JSON.stringify({ action: action || '', selector: normSelLocal(field.selector || field.optionSelector || field.clickSelector), value: field.value || null, name: field.name || null });
      } catch (e) { actionKey = null; }
      if (actionKey && window.__autofill_completed_actions && window.__autofill_completed_actions[actionKey]) {
        console.log('[AutofillBot] action skipped (already completed):', actionKey, field);
        try { sendLog({ level: 'info', evt: 'action.skipped', actionKey: actionKey, name: name || null, action: action || null }); } catch (e) {}
        return { ok: true, skipped: true, actionKey };
      }
    }

    // wrap the original logic so we can persist action completion after it finishes
    const exec = async () => {
    // Support config-driven grouped/page actions of the form:
    // { when: { urlIncludes: 'route-search' }, actions: [ ... ] }
    // or { action: 'group', when: {...}, actions: [...] }
    if (isGroup) {
      const when = field.when || {};

      // Build a stable group key so we can mark it completed and skip re-runs
      const caseId = (__autofill_currentCaseId || 'global');
      const whenKey = JSON.stringify(when || {});
      function normSel(s) {
        if (!s) return '';
        if (Array.isArray(s)) return s.slice().map(String).sort().join('||');
        return String(s);
      }
      const actionsKey = Array.isArray(field.actions) ? field.actions.map(a => {
        return JSON.stringify({ action: a.action || '', selector: normSel(a.selector||a.optionSelector), value: a.value || null });
      }).join('||') : '';
      const groupKey = caseId + '::' + whenKey + '::' + actionsKey;
      if (window.__autofill_completed[groupKey]) {
        console.log('[AutofillBot] group skipped (already completed):', groupKey, when);
        try { sendLog({ level: 'info', evt: 'group.skipped', groupKey: groupKey, when: when || {} }); } catch (e) {}
        return { ok: true, skipped: true, reason: 'already-completed', groupKey };
      }

      console.log('[AutofillBot] group starting:', groupKey, when);
      try { sendLog({ level: 'info', evt: 'group.start', groupKey: groupKey, when: when || {} }); } catch (e) {}
      __autofill_currentGroupKey = groupKey;

      if (when.urlIncludes) {
        const r = await performAction({ action: 'waitForUrlIncludes', value: when.urlIncludes, timeout: when.timeout || field.timeout || 10000 });
        if (!r || !r.ok) return { ok: false, reason: 'waitForUrlIncludes-failed', want: when.urlIncludes };
      }
      if (when.selector) {
        const r = await performAction({ action: 'waitForSelector', selector: when.selector, timeout: when.timeout || field.timeout || 10000 });
        if (!r || !r.ok) return { ok: false, reason: 'waitForSelector-failed', selector: when.selector };
      }

      const results = [];
      for (const a of field.actions) {
        const res = await performAction(a);
        results.push(res);
        await new Promise((r) => setTimeout(r, field.delayBetweenActions || 200));
      }

      // mark group completed so future runs won't re-execute it (persist to sessionStorage)
      try {
        window.__autofill_completed[groupKey] = true;
        sessionStorage.setItem('autofill_completed_v1', JSON.stringify(window.__autofill_completed));
        try { persistCompletedMaps(); } catch (e) {}
        try { sendLog({ level: 'info', evt: 'group.completed', groupKey: groupKey }); } catch (e) {}
      } catch (e) { console.warn('[AutofillBot] failed to persist completed state', e); }
      __autofill_currentGroupKey = null;
      return { ok: true, nested: results, groupKey };
    }
    // Direct shorthand: support { action: 'batch_fill', values: {...} }
    if (action === 'batch_fill' || action === 'batchFill' || action === 'batch-fill') {
      try {
        // Support two schemas: 1) explicit `fields` array, 2) legacy `selectors` + `values` map
        const entries = [];
        if (Array.isArray(field.fields) && field.fields.length) {
          entries.push(...field.fields);
        } else if (field.selectors && typeof field.selectors === 'object') {
          const sels = field.selectors || {};
          const vals = field.values || {};
          for (const key of Object.keys(sels)) {
            entries.push({ selector: sels[key], value: vals[key], name: key });
          }
        } else if (field.map && typeof field.map === 'object') {
          for (const k of Object.keys(field.map)) entries.push(Object.assign({ name: k }, field.map[k]));
        }

        const results = [];
        for (const e of entries) {
          const sel = e.selector || e.sel || null;
          if (!sel) { results.push({ ok: false, reason: 'missing-selector', entry: e }); continue; }
          await performAction({ action: 'waitForSelector', selector: sel, timeout: field.timeout || 8000 }).catch(() => null);
          // Try to inspect element to decide whether to fill or click/select
          let el = null;
          try { el = document.querySelector(sel); } catch (err) { el = null; }
          const explicit = (e.action || e.type || null);
          if (explicit) {
            results.push(await performAction({ action: explicit, selector: sel, value: e.value }));
            continue;
          }
          try {
            if (el) {
              const tag = (el.tagName || '').toLowerCase();
              const inputType = (el.type || '').toLowerCase();
              if (tag === 'select') {
                results.push(await performAction({ action: 'select', selector: sel, value: e.value }));
                continue;
              }
              if (tag === 'input' && (inputType === 'checkbox' || inputType === 'radio')) {
                results.push(await performAction({ action: 'click', selector: sel }));
                continue;
              }
            }
          } catch (err) { /* ignore element inspection errors */ }
          // Heuristic: if no value provided, click; otherwise fill
          if (e.value === undefined || e.value === null) {
            results.push(await performAction({ action: 'click', selector: sel }));
          } else {
            results.push(await performAction({ action: 'fill', selector: sel, value: e.value }));
          }
        }
        return { ok: true, results };
      } catch (err) {
        return { ok: false, reason: 'batch_fill-failed', error: String(err) };
      }
    }
    // Generic composite entry (backcompat): support { action: 'action', task: 'batch_fill', values: {...} }
    if (action === 'action') {
      const task = field.task || field.type || field.subAction || field.actionType || '';
      if (task === 'batch_fill' || task === 'batchFill' || task === 'batch-fill') {
        // delegate to the generic batch_fill handler (supports legacy selectors+values)
        return await performAction(Object.assign({ action: 'batch_fill' }, { fields: field.fields, selectors: field.selectors, values: field.values, map: field.map, timeout: field.timeout }));
      }
      // If provided an array of nested actions, execute them sequentially
      if (Array.isArray(field.actions)) {
        const results = [];
        for (const a of field.actions) {
          // ensure each nested action has an action name
          const res = await performAction(a);
          results.push(res);
        }
        return { ok: true, nested: results };
      }
    }
    // Composite action: fill passenger information (driven entirely by config)
    if (action === 'fill_passenger_info') {
      try {
        const vals = field.values || {};
        // selectors must be provided in the config (no site-specific defaults)
        const sels = field.selectors || {};

        const firstSel = sels.firstName || sels.first || sels.givenName || null;
        const lastSel = sels.lastName || sels.last || sels.familyName || null;
        const emailSel = sels.email || sels.address || null;
        const emailConfirmSel = sels.emailConfirm || sels.email_confirm || null;
        const agreementSel = sels.agreement || sels.agreementCheckbox || null;
        const submitSel = sels.submit || sels.submitButton || null;

        // If no selectors provided for any field, fail early so caller can supply a config
        if (!firstSel && !lastSel && !emailSel && !agreementSel && !submitSel) {
          return { ok: false, reason: 'selectors-missing', detail: 'fill_passenger_info requires selectors in config' };
        }

        if (firstSel) {
          await performAction({ action: 'waitForSelector', selector: firstSel, timeout: 8000 }).catch(() => null);
          await performAction({ action: 'fill', selector: firstSel, value: vals.firstName || vals.first || '' });
        }
        if (lastSel) {
          await performAction({ action: 'waitForSelector', selector: lastSel, timeout: 8000 }).catch(() => null);
          await performAction({ action: 'fill', selector: lastSel, value: vals.lastName || vals.last || '' });
        }
        if (emailSel) {
          await performAction({ action: 'waitForSelector', selector: emailSel, timeout: 8000 }).catch(() => null);
          await performAction({ action: 'fill', selector: emailSel, value: vals.email || vals.address || '' });
        }
        if (emailConfirmSel) {
          await performAction({ action: 'waitForSelector', selector: emailConfirmSel, timeout: 8000 }).catch(() => null);
          await performAction({ action: 'fill', selector: emailConfirmSel, value: vals.emailConfirm || vals.email_confirm || vals.email || '' });
        }
        if (agreementSel) {
          await performAction({ action: 'waitForSelector', selector: agreementSel, timeout: 8000 }).catch(() => null);
          await performAction({ action: 'click', selector: agreementSel });
        }
        if (submitSel) {
          await performAction({ action: 'waitForSelector', selector: submitSel, timeout: 8000 }).catch(() => null);
          await performAction({ action: 'click', selector: submitSel });
        }

        return { ok: true };
      } catch (e) {
        console.warn('[AutofillBot] fill_passenger_info failed', e);
        return { ok: false, reason: 'fill-passenger-failed', error: String(e) };
      }
    }
    // Custom action: choose_option (generic)
    if (action === 'choose_option') {
      const {
        optionSelector,
        clickSelector,
        confirmSelector,
        scoringRules = []
      } = field;
      // Collect option container elements
      const options = Array.from(document.querySelectorAll(optionSelector || ''));
      // If no option containers found, try to fall back to radios matching clickSelector
      if (options.length === 0 && clickSelector) {
        try {
          const radios = Array.from(document.querySelectorAll(clickSelector));
          if (radios.length === 1) {
            try { radios[0].click(); } catch (e) { radios[0].dispatchEvent(new MouseEvent('click', { bubbles: true })); }
            if (confirmSelector) { const confirmBtn = document.querySelector(confirmSelector); if (confirmBtn) { try { confirmBtn.click(); } catch (e) { confirmBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); } } }
            return { ok: true, picked: 'single-radio-fallback', optionCount: 0 };
          }
          const checked = radios.find(r => r.checked);
          if (checked) {
            if (confirmSelector) { const confirmBtn = document.querySelector(confirmSelector); if (confirmBtn) { try { confirmBtn.click(); } catch (e) { confirmBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); } } }
            return { ok: true, picked: 'existing-checked-radio', optionCount: radios.length };
          }
        } catch (e) { console.warn('[AutofillBot] choose_option: fallback radios check failed', e); }
      }

      // Score option containers using provided scoringRules (entirely config-driven)
      let scored = [];
      for (const optionEl of options) {
        let score = 0;
        const matches = [];
        for (const rule of scoringRules || []) {
          try {
            if (!rule || !rule.selector) continue;
            const el = optionEl.querySelector(rule.selector);
            if (el) {
              if (rule.attribute && rule.value !== undefined) {
                if (el.getAttribute(rule.attribute) === rule.value) { score += (rule.priority || 1); matches.push(rule); }
              } else {
                score += (rule.priority || 1); matches.push(rule);
              }
            }
          } catch (e) {}
        }
        scored.push({ optionEl, score, matches });
      }

      // Prefer highest score; if all zero, pick first option element
      scored.sort((a, b) => b.score - a.score);
      const chosen = (scored.length ? scored[0] : null);
      const targetOption = chosen && (chosen.optionEl) ? chosen.optionEl : (options.length ? options[0] : null);
      if (!targetOption) return { ok: false, reason: 'no-options-found', optionsCount: options.length };

      // Determine click target inside the chosen option container.
      // Strategy (in order):
      // 1) targetOption.querySelector(clickSelector)
      // 2) input[type=radio][name] inside targetOption
      // 3) any input[type=radio] inside targetOption
      // 4) label inside targetOption
      // 5) targetOption itself
      let clickTarget = null;
      if (clickSelector) {
        try { clickTarget = targetOption.querySelector(clickSelector); } catch (e) { clickTarget = null; }
      }
      if (!clickTarget) clickTarget = targetOption.querySelector('input[type="radio"][name]') || targetOption.querySelector('input[type="radio"]');
      if (!clickTarget) clickTarget = targetOption.querySelector('label') || targetOption;

      // If the configured flag `skipClickIfAlreadySelected` is set, and the
      // target radio is already checked, skip clicking the radio/label and
      // directly click the confirm button. This keeps the behavior in code
      // while letting configs opt into the shortcut.
      try {
        const radio = (clickTarget && clickTarget.tagName && clickTarget.tagName.toLowerCase() === 'input' && clickTarget.type === 'radio') ? clickTarget : (targetOption.querySelector('input[type="radio"]') || null);
        if (radio && radio.checked && field.skipClickIfAlreadySelected) {
          try {
            if (confirmSelector) {
              const confirmBtn = document.querySelector(confirmSelector);
              if (confirmBtn) { try { confirmBtn.click(); } catch (e) { confirmBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); } }
            }
          } catch (e) {}
          return { ok: true, picked: 'already-checked-skip-click', optionCount: options.length };
        }

        // If the clickTarget is a label, prefer clicking the label (triggers UI handlers)
        if (clickTarget && clickTarget.tagName && clickTarget.tagName.toLowerCase() === 'label') {
          try { clickTarget.click(); } catch (e) { clickTarget.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
        } else if (clickTarget) {
          try { clickTarget.click(); } catch (e) { try { clickTarget.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch (e2) {} }
        }
      } catch (e) {}

      // If we clicked an input radio, dispatch change/input to ensure handlers run
      try {
        const radio = (clickTarget && clickTarget.tagName && clickTarget.tagName.toLowerCase() === 'input' && clickTarget.type === 'radio') ? clickTarget : (targetOption.querySelector('input[type="radio"]') || null);
        if (radio) {
          try { radio.checked = true; } catch (e) {}
          try { radio.dispatchEvent(new Event('input', { bubbles: true })); radio.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
        }
      } catch (e) {}

      // Click confirm if requested
      try {
        if (confirmSelector) {
          const confirmBtn = document.querySelector(confirmSelector);
          if (confirmBtn) { try { confirmBtn.click(); } catch (e) { confirmBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); } }
        }
      } catch (e) {}

      return { ok: true, picked: (chosen && chosen.matches ? chosen.matches.map(r => r.selector).join(',') : ''), option: (targetOption && targetOption.outerHTML) };
    }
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
      const want = String(value || field.value || '') || '';
      const wantLower = want.toLowerCase();
      const timeoutMs = field.timeout || 10000;
      // immediate match
      try {
        if (wantLower && (location.href || '').toLowerCase().indexOf(wantLower) !== -1) return { ok: true, url: location.href };
      } catch (e) {}
      // wait for future URL-change events
      return await new Promise((resolve) => {
        let done = false;
        const onUrl = (ev) => {
          try {
            const href = (ev && ev.detail && ev.detail.url) || location.href;
            if (wantLower && (href || '').toLowerCase().indexOf(wantLower) !== -1) {
              done = true;
              cleanup();
              resolve({ ok: true, url: href });
            }
          } catch (e) {}
        };
        const t = setTimeout(() => {
          if (done) return;
          cleanup();
          resolve({ ok: false, reason: 'url-timeout', url: location.href });
        }, timeoutMs);
        function cleanup() {
          clearTimeout(t);
          window.removeEventListener('autofill-url-change', onUrl);
        }
        window.addEventListener('autofill-url-change', onUrl);
      });
    }

      // Wait until the element exists and is enabled (not disabled)
      if (action === 'waitForEnabled') {
        const sel = String(selector || field.selector || '');
        const timeoutMs = field.timeout || 10000;
        const startTs = Date.now();
        while (Date.now() - startTs < timeoutMs) {
          try {
            const el = document.querySelector(sel);
            if (el && !el.disabled) return { ok: true, selector: sel };
          } catch (e) {}
          await new Promise(r => setTimeout(r, 200));
        }
        return { ok: false, reason: 'not-enabled', selector: sel };
      }

    // From here on we expect an element selector for DOM actions
    let selCandidate = selector;
    if (!selCandidate) {
      console.warn('performAction missing selector for field', JSON.stringify(field, null, 2));
      return { ok: false, reason: 'selector-missing', field };
    }

    try {
      console.log('[AutofillBot] waitForSelector:', selCandidate);
      let el = await waitForSelector(selCandidate, 7000).catch(() => null);
      console.log('[AutofillBot] waitForSelector result:', el);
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
        // Click-specific fallback: try multiple heuristics to find an input/button
        if (action === 'click') {
          try {
            const selStr = String(selCandidate || '');
            // extract value or name whether quoted or not
            const valMatch = selStr.match(/value\s*=\s*(?:["']([^"']+)["']|([^\]\s,]+))/);
            const nameMatch = selStr.match(/name\s*=\s*(?:["']([^"']+)["']|([^\]\s,]+))/);
            // try exact matching on input/button value
            if (valMatch) {
              const wantV = valMatch[1] || valMatch[2];
              let found = Array.from(document.querySelectorAll('input,button')).find(c => String(c.value) === wantV || (c.getAttribute && c.getAttribute('value') === wantV));
              if (!found) {
                // try contains/ends-with heuristics
                found = Array.from(document.querySelectorAll('input[type=radio],input[type=checkbox],button')).find(c => (c.value || '').indexOf(wantV) !== -1 || (c.getAttribute && (c.getAttribute('value') || '').indexOf(wantV) !== -1));
              }
              if (found) {
                console.log('[AutofillBot] click-fallback: found by value', wantV, found);
                el = found;
              }
            }
            // If selector contains both name and value, try finding similar radio alternatives
            if (!el && valMatch && nameMatch) {
              const wantV = valMatch[1] || valMatch[2];
              const wantN = nameMatch[1] || nameMatch[2];
              try {
                const alt = tryFindRadioAlternative(wantN, wantV);
                if (alt) {
                  console.log('[AutofillBot] click-fallback: found alternative radio by name/prefix', wantN, wantV, alt);
                  el = alt;
                }
              } catch (e) {}
            }
            // try name matching
            if (!el && nameMatch) {
              const wantN = nameMatch[1] || nameMatch[2];
              const founds = Array.from(document.querySelectorAll(`[name="${wantN}"]`));
              if (founds && founds.length) {
                console.log('[AutofillBot] click-fallback: found by name', wantN, founds[0]);
                el = founds[0];
              }
            }
            // try direct attribute selector search (use exact attribute selector from config)
            if (!el && selStr && selStr.indexOf('[') !== -1) {
              try {
                const q = selStr;
                const found = document.querySelector(q);
                if (found) { console.log('[AutofillBot] click-fallback: found by direct querySelector', q); el = found; }
              } catch (e) {}
            }
            // try searching for radio by value alone
            if (!el && valMatch) {
              const wantV = valMatch[1] || valMatch[2];
              const found = document.querySelector(`input[type=radio][value*="${wantV}"]` ) || document.querySelector(`input[value*="${wantV}"]`);
              if (found) { console.log('[AutofillBot] click-fallback: found radio by value contains', wantV); el = found; }
            }
          } catch (e) {
            console.warn('[AutofillBot] click-fallback error', e);
          }
        }
        if (!el) {
          console.warn('Selector not found:', selCandidate);
          return { ok: false, reason: 'not-found', selector: selCandidate };
        }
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
        try { if (el.disabled) el.disabled = false; } catch (e) {}

        // Robust handling for checkboxes/radios: click associated label if present,
        // set checked state, dispatch input/change, then fallback to a real click.
        try {
          const tag = (el.tagName || '').toLowerCase();
          const type = (el.type || '').toLowerCase();
          if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
            let label = null;
            try {
              if (el.id) label = document.querySelector('label[for="' + el.id + '"]') || null;
            } catch (e) { label = null; }
            if (!label) {
              let p = el;
              while (p && p.parentElement) {
                p = p.parentElement;
                if (p && p.tagName && p.tagName.toLowerCase() === 'label') { label = p; break; }
              }
            }
            if (label) {
              try { label.click(); } catch (e) { try { label.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch (e2) {} }
            }
            try { el.checked = true; } catch (e) {}
            try { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
            const ok2 = ensureClick(el);
            if (!ok2) {
              try { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch (e) {}
            }
            return { ok: true, debug: debugInfo };
          }
        } catch (e) {}

        const ok = ensureClick(el);
        if (!ok) {
          try { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch (e) {}
        }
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
    };

    // execute and persist completion for non-group actions
    const result = await exec();
    if (actionKey && result && result.ok) {
      try {
        window.__autofill_completed_actions = window.__autofill_completed_actions || {};
        window.__autofill_completed_actions[actionKey] = true;
        sessionStorage.setItem('autofill_completed_actions_v1', JSON.stringify(window.__autofill_completed_actions));
        try { persistCompletedMaps(); } catch (e) {}
        try { sendLog({ level: 'info', evt: 'action.completed', actionKey: actionKey, action: action || null, name: name || null, result: result }); } catch (e) {}
        console.log('[AutofillBot] persisted action completion:', actionKey);
      } catch (e) { console.warn('[AutofillBot] failed to persist action key', e); }
    }
    return result;
  }

  // Single unified runtime message listener — accepts both .actions and .fields
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // respond to background pings so the service worker knows the content
    // script is present and avoids "message port closed" errors
    try {
      if (msg && msg.action === 'ping') {
        try { sendResponse({ ok: true }); } catch (e) {}
        return true;
      }
    } catch (e) {}
    if (!msg || msg.action !== 'fill') return false;
    try { __autofill_currentCaseId = msg.caseId || ('case-' + Date.now()); } catch (e) { __autofill_currentCaseId = 'case-' + Date.now(); }
    console.log('[AutofillBot] received fill message, caseId=', __autofill_currentCaseId);
    const actions = msg.actions || msg.fields || [];
    (async () => {
      const results = [];
      for (const fld of actions) {
        const res = await performAction(fld);
        results.push({ field: fld, result: res });
        await new Promise((r) => setTimeout(r, 200));
      }
      try { sendResponse({ ok: true, caseId: msg.caseId, results }); } catch (e) {}
      try {
        window.postMessage({ source: 'autofill-bot', event: 'completed', caseId: msg.caseId, results }, '*');
        console.log('[AUTOFILL_RESULT]', JSON.stringify({ caseId: msg.caseId, results }));
      } catch (e) {}
    })();
    return true;
  });

  // Also listen for messages posted to window by page/controller (executeScript fallback).
  window.addEventListener('message', (ev) => {
    try {
      const msg = ev && ev.data;
      if (!msg || msg.source !== 'autofill-bot-controller') return;
      // support { command: 'fill', actions, caseId }
      if (msg.command === 'fill' && Array.isArray(msg.actions)) {
        try { __autofill_currentCaseId = msg.caseId || ('case-' + Date.now()); } catch (e) { __autofill_currentCaseId = 'case-' + Date.now(); }
        console.log('[AutofillBot] window message fill, caseId=', __autofill_currentCaseId);
        (async () => {
          const results = [];
          for (const fld of msg.actions) {
            const res = await performAction(fld);
            results.push({ field: fld, result: res });
            await new Promise((r) => setTimeout(r, 250));
          }
          // notify the page controller
          try {
            window.postMessage({ source: 'autofill-bot', event: 'completed', caseId: msg.caseId, results }, '*');
            console.log('[AUTOFILL_RESULT]', JSON.stringify({ caseId: msg.caseId, results }));
          } catch (e) { console.warn('postMessage failed', e); }
        })();
      }
    } catch (e) { /* ignore malformed messages */ }
  });

  // Expose a small debugging / modular API to help inspect and reuse
  // pieces of the content script during development. This does not
  // change runtime behavior when the extension runs normally.
  try {
    window.AutofillBot = window.AutofillBot || {};
    window.AutofillBot.performAction = function(field) { return performAction(field); };
    window.AutofillBot.getCompletedGroups = function() { return window.__autofill_completed || {}; };
    window.AutofillBot.getCompletedActions = function() { return window.__autofill_completed_actions || {}; };
    window.AutofillBot.waitForSelector = function(sel, timeout) { return waitForSelector(sel, timeout); };
  } catch (e) { /* ignore in restricted contexts */ }
})();
