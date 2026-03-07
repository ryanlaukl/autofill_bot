// Background service worker: open three tabs and inject the content script
// Background service worker: handle runConfig messages and execute sequentially

const DEFAULT_URL = 'https://www.westjr.co.jp/travel-information/tc/tickets-passes/route-search/';

async function createTabWithRetry(createProps, attempts = 6, delay = 500) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await chrome.tabs.create(createProps);
    } catch (err) {
      // Common transient error: "Tabs cannot be edited right now (user may be dragging a tab)"
      if (i === attempts - 1) throw err;
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

async function openAndFillSequential(url, testCases, keepOpen) {
  // Open all tabs first and inject the content script, then send fill messages concurrently.
  const createdTabs = [];
  const caseResults = [];

  // create all tabs and inject script
  const noSelectorNeeded = new Set(['waitForUrlIncludes', 'waitForNavigation']);
  for (const tc of testCases) {
    try {
      const created = await createTabWithRetry({ url: url || DEFAULT_URL, active: false });
      await chrome.scripting.executeScript({ target: { tabId: created.id }, files: ['chrome-extension/contentScript.js'] });
      // small wait to allow page scripts to initialize
      await new Promise((r) => setTimeout(r, 800));
      createdTabs.push({ tc, tabId: created.id });

      // validate fields for missing selector/name and log details for debugging
      const missing = (tc.fields || []).map((f, i) => ({ i, f })).filter(x => !x.f.selector && !x.f.name && !noSelectorNeeded.has(x.f.action));
      if (missing.length) {
        try { console.error('Test case has fields missing selector/name', tc.id || tc.name, JSON.stringify(missing, null, 2)); } catch (e) { console.error('Test case has fields missing selector/name', tc.id || tc.name, missing); }
      }
    } catch (err) {
      const who = tc && (tc.id || tc.name) ? (tc.id || tc.name) : JSON.stringify(tc);
      console.error('Failed to create tab for case', who, err && err.message ? err.message : err);
    }
  }

  // send messages concurrently and wait for all responses (or timeouts)
  const promises = createdTabs.map(({ tc, tabId }) => {
    return new Promise((resolve) => {
      let done = false;
      try {
        chrome.tabs.sendMessage(tabId, { action: 'fill', caseId: tc.id || tc.name, fields: tc.fields || [] }, (resp) => {
          done = true;
          try { console.log('Received response from content script for', tc.id || tc.name, resp); } catch (e) {}
          resolve({ id: tc.id || tc.name, result: resp, tabId });
        });
      } catch (e) {
        // sendMessage can throw synchronously in some situations
        resolve({ id: tc.id || tc.name, result: { ok: false, reason: 'sendMessage-failed', error: e && e.message }, tabId });
        return;
      }
      // fallback timeout: resolve after 30s
      setTimeout(() => {
        if (!done) resolve({ id: tc.id || tc.name, result: { ok: false, reason: 'timeout' }, tabId });
      }, 30000);
    });
  });

  const results = await Promise.all(promises);

  for (const r of results) {
    caseResults.push({ id: r.id, result: r.result });
    if (!keepOpen && r.tabId) {
      try {
        await new Promise((r2) => setTimeout(r2, 800));
        chrome.tabs.remove(r.tabId).catch(() => {});
      } catch (e) {}
    }
  }

  return { ok: true, cases: caseResults };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.command === 'runConfig') {
    const cfg = msg.config || {};
    const testCases = cfg.test_cases || cfg.testCases || [];
    const url = cfg.url || DEFAULT_URL;
    // default to keeping tabs open unless caller explicitly sets keepOpen=false
    const keepOpen = (msg.keepOpen === undefined) ? true : !!msg.keepOpen;
    openAndFillSequential(url, testCases, keepOpen).then((res) => sendResponse(res)).catch((err) => sendResponse({ ok: false, error: err && err.message }));
    return true; // will respond asynchronously
  }
});

